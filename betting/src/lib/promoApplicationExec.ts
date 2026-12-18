import 'server-only';
import { prisma } from './prisma';
import { tenantById, tenantTzOffsetMin, DEFAULT_TZ_OFFSET_MIN } from './tenant';
import { parseRuleSpec, budgetRefFor, riskBandBlocks } from './promoRules';
import { materializedRiskBands } from './riskProfile';
import { capsFromLimits } from './promoCapSpec';
import { grantSweepAward } from './promoGrantCore';
import { PromoApplicationError } from './promoApplicationErrors';

/**
 * 活动发放申请 · **被审批闸调用的那一半**(批 3)。
 *
 * 为什么与 `promoApplications.ts` 分成两个文件:**打断一条 import 环**。
 *   `approvals` → `approvalActions` → 这里(执行发放)
 *   `promoApplications`(提交审批)→ `approvals`
 * 合成一个文件的话这条链会首尾相接,而环上的模块会在初始化时拿到 undefined ——
 * ESM 加载得动,**表现是运行时才炸**,而且炸在发钱那一刻。
 *
 * 所以判据很简单:**这个文件不许 import `approvals` / `approvalActions`。**
 */

/** 审批闸的指纹比对:这张申请对应的活动**此刻**的内容指纹。 */
export async function applicationRuleFingerprint(tenantId: string, applicationId: string): Promise<string | null> {
  const row = await prisma.promoApplication.findFirst({
    where: { id: applicationId, tenantId }, select: { ruleId: true },
  });
  if (!row) return null;
  const rule = await prisma.promoRule.findFirst({
    where: { id: row.ruleId, tenantId }, select: { contentHash: true },
  });
  return rule?.contentHash ?? null;
}

/**
 * 审批闸批准之后**真的发钱**。由 `approvalActions` 的执行器调用。
 *
 * **一行发放判定都不抄**:走的是与定时结算同一个 `grantSweepAward`(预算 fail-closed、
 * 总量闸、幂等锚、出款义务全在那里面)。抛错 = 执行被业务拦住,审批闸会把原因写回并转 FAILED。
 */
export async function executeApprovedApplication(a: {
  tenantId: string; applicationId: string; amountCents: bigint;
}): Promise<{ granted: boolean; deduped: boolean }> {
  const row = await prisma.promoApplication.findFirst({
    where: { id: a.applicationId, tenantId: a.tenantId },
  });
  if (!row) throw new PromoApplicationError('申请不存在');
  if (row.status !== 'SUBMITTED') throw new PromoApplicationError('这张申请已处理,请刷新后查看');
  // **批的钱必须就是发的钱**:审批闸 payload 里的快照与单子上的对不上,说明有人在中间改过 ——
  // 宁可停下来(这正是「审的是 A、发的是 B」那类缺陷唯一能被挡住的地方)。
  if (row.amountCents !== a.amountCents) {
    throw new PromoApplicationError('这张申请的金额与提交审批时不一致,已停止发放');
  }

  const rule = await prisma.promoRule.findFirst({ where: { id: row.ruleId, tenantId: a.tenantId } });
  if (!rule) throw new PromoApplicationError('活动不存在');
  if (rule.status !== 'ACTIVE') throw new PromoApplicationError('活动当前不是生效中,已停止发放');
  const parsed = parseRuleSpec(rule.spec);
  if (!parsed.ok) throw new PromoApplicationError('活动配置无法解析,已停止发放');
  const spec = parsed.spec;
  if (spec.trigger.kind !== 'sweep') throw new PromoApplicationError('活动内容与申请不符,已停止发放');

  // **风控硬闸在执行这一刻复查**(与调余额的上限、提现的状态同一条口径:挂起期间会变)。
  const bands = await materializedRiskBands(a.tenantId, [row.userId]);
  const riskBand = bands.get(row.userId) ?? null;
  // 只复查风控这一档:条件与报名在入列 / 申请那一刻已经判过,而**风控是唯一一条
  // 「变了就绝不能发」的引擎级硬闸**(不可由规则覆盖)。判据直接用那个谓词,
  // 不借 `sweepCandidateVerdict` 喂假值去撞它的第一档 —— 那种写法在判定顺序一变就静默失效。
  if (riskBandBlocks(riskBand)) {
    throw new PromoApplicationError('该玩家的风控档已变为高风险,引擎级硬闸不发放');
  }

  const tenant = await tenantById(a.tenantId);
  const res = await grantSweepAward({
    tenantId: a.tenantId, tenant, rule, spec, action: spec.actions[0],
    userId: row.userId, amountCents: row.amountCents, basisCents: row.basisCents,
    sourceRef: row.sourceRef, periodKey: row.periodKey,
    // 本期结束时刻已经过去了,拿不回来 —— 用申请单的创建时刻(它就在本期之后),
    // 只进 sourceMeta 的 `occurredAt`,不参与任何窗口判定。
    occurredAt: row.createdAt,
    riskBand, caps: capsFromLimits(spec.limits),
    // **兜底只许有一个值**:裸写 0 的话同一个租户在两条路上按两把尺子切日界。
    offsetMin: tenant ? tenantTzOffsetMin(tenant) : DEFAULT_TZ_OFFSET_MIN,
    budgetRef: budgetRefFor(spec, { id: rule.id }),
  });
  const deduped = res === null || !res.granted;
  await prisma.promoApplication.updateMany({
    where: { id: row.id, status: 'SUBMITTED' },
    data: {
      status: 'APPROVED', activeKey: null, resolvedAt: new Date(),
      // 去重命中(本期本人已经发过)也算处理完 —— 但要留痕,否则运营会以为这笔是新发的。
      ...(deduped ? { failReason: '本期这笔奖励此前已经发过,未重复发放' } : {}),
    },
  });
  return { granted: !deduped, deduped };
}

/** 执行失败时把原因写回申请单 —— 审批闸那条请求转 FAILED,申请单也要跟着落终态。 */
export async function failApplication(tenantId: string, applicationId: string, reason: string): Promise<void> {
  await prisma.promoApplication.updateMany({
    where: { id: applicationId, tenantId, status: 'SUBMITTED' },
    data: { status: 'FAILED', activeKey: null, resolvedAt: new Date(), failReason: reason.slice(0, 300) },
  });
}
