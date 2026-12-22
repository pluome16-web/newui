import 'server-only';
import { prisma } from './prisma';
import { PromoApplicationError } from './promoApplicationErrors';
import { writeAudit } from './audit';
import { tenantById, tenantTzOffsetMin } from './tenant';
import { reportTzOf } from './reportTz';
import { previousPeriodTz } from './cashbackPeriods';
import { netLossByUser, netDepositByUser} from './cashback';
import { parseRuleSpec, budgetRefFor, needsAccountState, riskBandBlocks, windowEnded, windowNotStarted, type RuleSpec } from './promoRules';
import { playerContextFor, accountStateFor } from './promoPlayerContext';
import { materializedRiskBands } from './riskProfile';
import { capsFromLimits } from './promoCapSpec';
import { enrollmentsOf } from './promoOptIn';
import { requiresOptIn } from './promoOptInSpec';
import { sweepCandidateVerdict } from './promoSweepSpec';
import { grantSweepAward } from './promoGrantCore';
import { allowsSelfApply, applicationStaleVerdict, selfApplyBlockReason } from './promoApplicationSpec';
import { isApplicationInFlight, type PromoApplicationStatusKey } from './promoApplicationStates';
import { requireApproval } from './approvals';
import { applicationWindowRefusal } from './promoApplicationExec';
import type { PromoApplicationOrigin } from '@prisma/client';

/**
 * 活动发放申请 · 服务层(批 3,PRD `docs/prd/2026-09-18-promo-p0-coverage.md` §3.3C)
 *
 * 判据在纯层(`promoApplicationSpec` 管在途/过期/防锁死,`promoSweepSpec` 管够不够格与金额),
 * 这一层只做取数与落行。
 *
 * ── 两层各管各的 ────────────────────────────────────────────────────────────
 * ① **申请单**(本文件):玩家点「申请」或系统按周期算出名单时落一行。玩家可撤回。
 * ② **审批闸**:运营点「批准发放」时提交一条 `ApprovalRequest`,由**另一个人**批
 *    (闸①禁自批,不可配不可绕)。**钱是那条请求执行时发的**,不是这里发的。
 *
 * 之所以要两层:`ApprovalRequest.requestedBy` 是 `Operator.id`,**玩家塞不进去**。
 * 硬把玩家塞进操作员的位置,就会让「不能批准自己提交的申请」这道闸对玩家的申请失效。
 */

export { PromoApplicationError } from './promoApplicationErrors';
export { executeApprovedApplication, failApplication, applicationRuleFingerprint } from './promoApplicationExec';

// ── 惰性过期 ────────────────────────────────────────────────────────────────
/**
 * 超时未审的落库。**惰性判定,不加 cron**(PRD §3.3C 沿用审批闸的既有决策)。
 *
 * 三个读入口各调一次(后台队列 / 后台统计 / 玩家活动页)—— 不落的话它们会永久占住
 * 「同一期只能有一张」那个位置,玩家再也申请不了,而页面上看起来只是「审核中」。
 */
export async function sweepStaleApplications(
  tenantId: string, scope?: { ruleId?: string; userId?: string },
): Promise<number> {
  // **作用域要收窄到调用点真正关心的那一批**:玩家活动页每次打开都会调一次,
  // 扫全租户的待审行是把一个后台队列的成本挂到最热的玩家页上(「规模 = 极小」那条债)。
  const rows = await prisma.promoApplication.findMany({
    where: {
      tenantId, status: 'PENDING',
      ...(scope?.ruleId ? { ruleId: scope.ruleId } : {}),
      ...(scope?.userId ? { userId: scope.userId } : {}),
    },
    select: { id: true, status: true, createdAt: true },
  });
  const now = new Date();
  let n = 0;
  for (const r of rows) {
    const verdict = applicationStaleVerdict(r, now);
    if (!verdict) continue;
    const res = await prisma.promoApplication.updateMany({
      where: { id: r.id, status: 'PENDING' },
      data: { ...verdict, activeKey: null, resolvedAt: now },
    });
    n += res.count;
  }
  return n;
}

// ── 落单 ────────────────────────────────────────────────────────────────────
export interface EnsureApplicationInput {
  tenantId: string;
  rule: { id: string; version: number; contentHash: string };
  userId: string;
  origin: PromoApplicationOrigin;
  sourceRef: string;
  periodKey: string;
  amountCents: bigint;
  basisCents: bigint;
}

/**
 * 落一张待审申请。**同一活动同一周期只有一张在途**,靠 `@@unique(tenantId, ruleId, activeKey)`。
 *
 * ⚠️ 用 `createMany({ skipDuplicates: true })` 作锚,**不得** `create()` + 捕获唯一冲突 ——
 * 事务内的唯一冲突会 ABORT 整个事务(ADR-21 约束 1),而这个函数完全可能被包进事务里调。
 *
 * 撞上占位时**先判一次死活**:占位的那张可能已经超过 7 天(惰性过期的必然结果),
 * 就地落终态、释放占位、重试一次。少了这一步的表现是「这一期永远建不出申请,且零提示」。
 */
export async function ensureApplication(input: EnsureApplicationInput): Promise<{ created: boolean; id: string }> {
  const data = {
    tenantId: input.tenantId, ruleId: input.rule.id, userId: input.userId,
    origin: input.origin, status: 'PENDING' as const,
    sourceRef: input.sourceRef, periodKey: input.periodKey,
    amountCents: input.amountCents, basisCents: input.basisCents,
    ruleVersion: input.rule.version, ruleContentHash: input.rule.contentHash,
    activeKey: input.sourceRef,
  };
  const res = await prisma.promoApplication.createMany({ data: [data], skipDuplicates: true });
  if (res.count > 0) {
    const row = await findActive(input.tenantId, input.rule.id, input.sourceRef);
    if (!row) throw new PromoApplicationError('申请没有落库,请重试');
    return { created: true, id: row.id };
  }
  const holder = await findActive(input.tenantId, input.rule.id, input.sourceRef);
  if (!holder) {
    // 竞态下已经被别人释放了 —— 再插一次。
    await prisma.promoApplication.createMany({ data: [data], skipDuplicates: true });
    const row = await findActive(input.tenantId, input.rule.id, input.sourceRef);
    if (!row) throw new PromoApplicationError('申请没有落库,请重试');
    return { created: true, id: row.id };
  }
  const verdict = applicationStaleVerdict(holder, new Date());
  if (!verdict) return { created: false, id: holder.id };
  const released = await prisma.promoApplication.updateMany({
    where: { id: holder.id, status: 'PENDING' },
    data: { ...verdict, activeKey: null, resolvedAt: new Date() },
  });
  if (released.count === 0) return { created: false, id: holder.id };
  await prisma.promoApplication.createMany({ data: [data], skipDuplicates: true });
  const row = await findActive(input.tenantId, input.rule.id, input.sourceRef);
  if (!row) throw new PromoApplicationError('申请没有落库,请重试');
  return { created: true, id: row.id };
}

async function findActive(tenantId: string, ruleId: string, activeKey: string) {
  return prisma.promoApplication.findFirst({
    where: { tenantId, ruleId, activeKey },
    select: { id: true, status: true, createdAt: true },
  });
}

// ── 玩家侧:算一遍本期该拿多少 ──────────────────────────────────────────────
export interface SelfApplyQuote {
  periodKey: string;
  periodStart: Date;
  periodEnd: Date;
  basisCents: bigint;
  amountCents: bigint;
  /** null = 够格;否则是**给玩家看的**拒绝原因(不透露判定细节)。 */
  blockReason: string | null;
}

/**
 * 「这个玩家现在申请的话,能拿多少」。
 *
 * ⚠️ **算的是上一个已结束的周期**(`previousPeriodTz`),与定时结算完全同一个窗口、
 * 同一个 `periodKey` —— 所以申请单的 `sourceRef` 与定时结算那条路的幂等锚**是同一个串**,
 * 同一期不可能因为「玩家申请了一次、定时结算又算了一次」发两笔。
 *
 * **绝不在这里自己按「此刻往回 N 天」算窗口** —— #219 的 P0 就是这么来的(周期键每天前移、
 * 窗口重叠六天,同一笔亏损被按天重返最多 7 次)。
 *
 * ⚠️ 与玩家活动页卡片上那个「预计金额」**不是同一个数**,这是有意的:卡片显示的是
 * **当前这个还没结束的周期**的滑动估算(措辞「预计 · 以实际结算为准」),
 * 而能申请的只有**已经结束的那一期**。把估算拿来当申请金额,发出去的钱就会与结算口径漂移。
 */
export async function selfApplyQuote(a: {
  tenantId: string; userId: string; rule: { id: string }; spec: RuleSpec; now: Date;
}): Promise<SelfApplyQuote> {
  if (a.spec.trigger.kind !== 'sweep') throw new PromoApplicationError('这个活动不支持申请');
  const tz = await reportTzOf(a.tenantId);
  const { start, end, key } = previousPeriodTz(a.spec.trigger.period, a.now, tz);
  // **时间窗闸**(X17b · PRD `2026-12-21-promo-application-window.md`,PO D-724):按**被申请的这一期**判,
  // 与定时结算(`promoSweepExecutor`)逐字同一句:结束一侧喂这一期的终点 `end`,开始一侧喂这一期的
  // **起点** `start`(X21 · PRD `2026-12-22-promo-window-tenant-days.md` §3.3,PO D-736 题二 A:
  // 只发整期都在活动内的周期)。判在**算钱之前**:不在窗口内就不取数、不算钱,给 0 和玩家文案;
  // `applySelf` 经这里抛出。提交审批 / 审批执行手里只有周期键,走 `applicationWindowRefusal`(同一对函数)。
  //
  // 开始一侧的玩家文案分两句(§3.6 · O-2):**此刻**活动还没开始 →「活动尚未开始」;此刻已开始、
  // 只是被申请的这一期在开始之前 →「这一期在活动开始之前」。判「此刻」用同一个 `windowNotStarted`。
  const outside = windowEnded(a.spec, end) ? '活动已结束,不能再申请'
    : windowNotStarted(a.spec, start)
      ? (windowNotStarted(a.spec, a.now) ? '活动尚未开始,不能申请' : '这一期在活动开始之前,不能申请')
      : null;
  if (outside) {
    return { periodKey: key, periodStart: start, periodEnd: end, basisCents: 0n, amountCents: 0n, blockReason: outside };
  }
  // **基数按人群取**(2026-09-20,PRD `2026-09-18-deposit-sum-sweep.md` §3.6 第 5 处)。
  //
  // ⚠️ **这里原来是无条件 `netLossByUser`** —— 那在只有一个人群时是对的,
  // 加了「按净存款圈人」之后就变成:运营给达标活动勾上申请制,玩家点「申请」,
  // 系统**按他的净亏损**算出基数,喂给下面那个 `sweepCandidateVerdict` 决定
  // 够不够门槛、发多少钱。**发错钱,零报错。**
  //
  // 与玩家活动页那两处的区别要记住:那边错的是「玩家看到什么」,
  // 这一处错的是「实际发多少」——所以它单独钉了一条守卫,不并进玩家页那三条。
  //
  // 两个聚合都收到单人作用域(批六那条口径:全租户聚合完再取自己那一行是打库放大器)。
  const rows = a.spec.trigger.population === 'netDeposit'
    ? await netDepositByUser(a.tenantId, start, end, { userId: a.userId })
    : await netLossByUser(a.tenantId, start, end, { userId: a.userId });
  const basisCents = rows.get(a.userId) ?? 0n;

  const bands = await materializedRiskBands(a.tenantId, [a.userId]);
  const player = await playerContextFor(a.tenantId, a.userId, end);
  const accountState = needsAccountState(a.spec.conditions)
    ? await accountStateFor(a.tenantId, a.userId, { start, end })
    : undefined;
  const enrolledAt = requiresOptIn(a.spec)
    ? (await enrollmentsOf(prisma, a.tenantId, a.userId, [a.rule.id])).enrolledAt(a.rule.id)
    : null;

  // **判定单源** —— 与定时结算走同一个 `sweepCandidateVerdict`。
  const verdict = sweepCandidateVerdict(a.spec, {
    riskBand: bands.get(a.userId) ?? null,
    basisCents, periodStart: start, asOf: end, enrolledAt, player, accountState,
  });
  return {
    periodKey: key, periodStart: start, periodEnd: end, basisCents,
    amountCents: verdict.ok ? verdict.amountCents : 0n,
    // 玩家侧只说「这一期你还没有可申请的金额」那一档人话,不把内部判据抖给他;
    // 运营侧要看的原因在申请单与后台队列上(PRD §3.3D「拒绝要说得出原因」的分工)。
    blockReason: verdict.ok ? null : '你这一期还没有可申请的金额',
  };
}

/**
 * 玩家自己申请。`tenantId` / `userId` 都来自会话,**不信任何传参**(隔离铁律)。
 */
export async function applySelf(a: { tenantId: string; userId: string; ruleId: string }): Promise<{
  applicationId: string; amountCents: bigint; created: boolean;
}> {
  const rule = await prisma.promoRule.findFirst({
    where: { id: a.ruleId, tenantId: a.tenantId },
    select: { id: true, spec: true, status: true, version: true, contentHash: true },
  });
  if (!rule) throw new PromoApplicationError('活动不存在');
  if (rule.status !== 'ACTIVE') throw new PromoApplicationError('活动当前不可申请');
  const parsed = parseRuleSpec(rule.spec);
  if (!parsed.ok) throw new PromoApplicationError('活动配置有问题,请联系在线客服');
  if (!allowsSelfApply(parsed.spec)) {
    throw new PromoApplicationError('这个活动不需要申请,符合条件会由平台处理');
  }
  const now = new Date();
  const quote = await selfApplyQuote({ tenantId: a.tenantId, userId: a.userId, rule, spec: parsed.spec, now });
  if (quote.blockReason) throw new PromoApplicationError(quote.blockReason);

  const sourceRef = `${quote.periodKey}:${a.userId}`;
  // **重复申请要说人话,不许静默成功** —— `ensureApplication` 撞上在途单时只会返回
  // `created:false`,接口照样 200,玩家那边什么都没变,他会以为自己交了两张。
  // 判据单源纯层 `selfApplyBlockReason`(玩家页的按钮状态用的是同一张表)。
  const existing = await prisma.promoApplication.findFirst({
    where: { tenantId: a.tenantId, ruleId: a.ruleId, userId: a.userId },
    orderBy: { createdAt: 'desc' },
    select: { status: true, createdAt: true },
  });
  // 已经超过 7 天的那张**不算在途**(惰性判定):不先判一次的话,一张早该作废的单
  // 会把这个玩家永久挡在门外,而页面上只写着「审核中」。
  const inFlightStatus = existing && !applicationStaleVerdict(existing, new Date())
    ? (existing.status as PromoApplicationStatusKey) : null;
  const blocked = selfApplyBlockReason({
    allowsSelfApply: true, loggedIn: true, inFlightStatus, amountCents: quote.amountCents,
  });
  if (blocked) throw new PromoApplicationError(blocked);

  const r = await ensureApplication({
    tenantId: a.tenantId, rule, userId: a.userId, origin: 'PLAYER',
    sourceRef, periodKey: quote.periodKey,
    amountCents: quote.amountCents, basisCents: quote.basisCents,
  });
  return { applicationId: r.id, amountCents: quote.amountCents, created: r.created };
}

/** 玩家撤回自己的申请。**只能撤自己的、只能撤还没被运营提交审批的那一张。** */
export async function cancelSelf(a: { tenantId: string; userId: string; applicationId: string }): Promise<void> {
  const n = await prisma.promoApplication.updateMany({
    where: { id: a.applicationId, tenantId: a.tenantId, userId: a.userId, status: 'PENDING' },
    data: { status: 'CANCELLED', activeKey: null, resolvedAt: new Date(), failReason: '玩家已撤回' },
  });
  // **说人话**,不静默失败:运营已经点了「批准发放」之后就撤不了了,而玩家需要知道为什么。
  if (n.count === 0) throw new PromoApplicationError('这张申请已经在处理中或已处理完,撤不回来了');
}

/** 玩家活动页:这个人在这批活动上分别有没有在途 / 已处理的申请(取最近那一张)。 */
export async function applicationsOf(
  tenantId: string, userId: string, ruleIds: ReadonlyArray<string>,
): Promise<ReadonlyMap<string, { id: string; status: PromoApplicationStatusKey; amountCents: bigint }>> {
  if (ruleIds.length === 0) return new Map();
  // 只扫这个玩家自己的 —— 他要看到的只是「我那张单还算不算在途」。
  await sweepStaleApplications(tenantId, { userId });
  const rows = await prisma.promoApplication.findMany({
    where: { tenantId, userId, ruleId: { in: [...ruleIds] } },
    orderBy: { createdAt: 'desc' },
    select: { id: true, ruleId: true, status: true, amountCents: true },
  });
  const out = new Map<string, { id: string; status: PromoApplicationStatusKey; amountCents: bigint }>();
  for (const r of rows) {
    if (out.has(r.ruleId)) continue; // 最近一张
    out.set(r.ruleId, { id: r.id, status: r.status as PromoApplicationStatusKey, amountCents: r.amountCents });
  }
  return out;
}

// ── 后台:队列与统计 ────────────────────────────────────────────────────────
export interface ApplicationRow {
  id: string;
  ruleId: string;
  ruleName: string;
  username: string;
  origin: PromoApplicationOrigin;
  status: string;
  periodKey: string;
  amountCents: string;
  basisCents: string;
  failReason: string | null;
  createdAt: Date;
  resolvedAt: Date | null;
  resolvedBy: string | null;
}

export async function listApplications(a: {
  tenantId: string; status?: string | null; skip: number; take: number;
}): Promise<{ rows: ApplicationRow[]; total: number }> {
  await sweepStaleApplications(a.tenantId);
  const where = {
    tenantId: a.tenantId,
    ...(a.status && a.status !== 'ALL' ? { status: a.status as never } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.promoApplication.findMany({
      where,
      // 待处理的按等得最久的在前(与审批待办同一条口径),其余最新在前;
      // 末尾补 id 只为翻页稳定。
      orderBy: a.status === 'PENDING' ? [{ createdAt: 'asc' }, { id: 'asc' }] : [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: a.skip, take: a.take,
    }),
    prisma.promoApplication.count({ where }),
  ]);
  const ruleNames = new Map(
    (await prisma.promoRule.findMany({
      where: { tenantId: a.tenantId, id: { in: [...new Set(rows.map((r) => r.ruleId))] } },
      select: { id: true, displayName: true },
    })).map((r) => [r.id, r.displayName]),
  );
  const usernames = new Map(
    (await prisma.user.findMany({
      where: { tenantId: a.tenantId, id: { in: [...new Set(rows.map((r) => r.userId))] } },
      select: { id: true, username: true },
    })).map((u) => [u.id, u.username]),
  );
  return {
    total,
    rows: rows.map((r) => ({
      id: r.id, ruleId: r.ruleId,
      ruleName: ruleNames.get(r.ruleId) ?? r.ruleId,
      username: usernames.get(r.userId) ?? r.userId,
      origin: r.origin, status: r.status, periodKey: r.periodKey,
      amountCents: r.amountCents.toString(), basisCents: r.basisCents.toString(),
      failReason: r.failReason, createdAt: r.createdAt,
      resolvedAt: r.resolvedAt, resolvedBy: r.resolvedBy,
    })),
  };
}

/**
 * 一批活动各有多少笔待处理 / 超时作废(后台活动列表一次取回,免得逐行查)。
 *
 * **超时作废必须数得出来**(PRD 四格「失败信号」):运营看得见「这一期有 N 笔因超时未审
 * 而没发」,否则就是本节自己要防的「静默挂到过期」—— 钱没发,而列表上一切正常。
 */
export async function applicationCounts(
  tenantId: string, ruleIds: ReadonlyArray<string>,
): Promise<ReadonlyMap<string, { pending: number; expired: number }>> {
  if (ruleIds.length === 0) return new Map();
  await sweepStaleApplications(tenantId);
  const rows = await prisma.promoApplication.groupBy({
    by: ['ruleId', 'status'],
    where: { tenantId, ruleId: { in: [...ruleIds] }, status: { in: ['PENDING', 'SUBMITTED', 'EXPIRED'] } },
    _count: { _all: true },
  });
  const out = new Map<string, { pending: number; expired: number }>();
  for (const id of ruleIds) out.set(id, { pending: 0, expired: 0 });
  for (const r of rows) {
    const cur = out.get(r.ruleId)!;
    // PENDING 与 SUBMITTED 都算「还没发出去、还等着人」—— 运营要的是这个总数。
    if (r.status === 'EXPIRED') cur.expired += r._count._all;
    else cur.pending += r._count._all;
  }
  return out;
}

/**
 * 一条活动的申请统计。**超时作废必须单独数得出来**(PRD 四格「失败信号」)——
 * 与「条件不满足」「预算不足」分开,否则就是本节自己要防的「静默挂到过期」。
 */
export async function applicationStats(tenantId: string, ruleId: string): Promise<{
  pending: number; submitted: number; approved: number; rejected: number; expired: number; failed: number;
}> {
  await sweepStaleApplications(tenantId, { ruleId });
  const rows = await prisma.promoApplication.groupBy({
    by: ['status'], where: { tenantId, ruleId }, _count: { _all: true },
  });
  const n = (s: string) => rows.find((r) => r.status === s)?._count._all ?? 0;
  return {
    pending: n('PENDING'), submitted: n('SUBMITTED'), approved: n('APPROVED'),
    rejected: n('REJECTED'), expired: n('EXPIRED'), failed: n('FAILED'),
  };
}

// ── 后台:拒绝 / 提交审批 ──────────────────────────────────────────────────
/** 运营拒绝一笔。**不走审批闸** —— 它不发钱,而让「不发钱」也要两个人点,只会让队列堵死。 */
export async function rejectApplication(a: {
  tenantId: string; applicationId: string; operatorLabel: string; reason: string;
}): Promise<void> {
  const reason = a.reason.trim();
  // 原因必填且服务端校验(与人工调额同一条口径:事后追责唯一能问的就是它)。
  if (!reason) throw new PromoApplicationError('请填写拒绝原因');
  const n = await prisma.promoApplication.updateMany({
    where: { id: a.applicationId, tenantId: a.tenantId, status: 'PENDING' },
    data: { status: 'REJECTED', activeKey: null, resolvedAt: new Date(), resolvedBy: a.operatorLabel, failReason: reason },
  });
  if (n.count === 0) throw new PromoApplicationError('这张申请已处理,请刷新后查看');
  await writeAudit({
    tenantId: a.tenantId, actorLabel: a.operatorLabel, action: 'promo.application.reject',
    targetType: 'PromoApplication', targetId: a.applicationId, metadata: { reason },
  });
}

/**
 * 运营点「批准发放」→ **提交进统一审批闸**,由另一个人批准后才真的发钱。
 *
 * ⚠️ 这里不判「租户开没开审批总开关」——`promo.applicationApprove` 在
 * `approvalSpec.ALWAYS_REQUIRED_ACTIONS` 里,`requiredFor` 对它下限为 1。
 * 总开关关着时它**仍然要审**,那正是 PRD §3.3C 要解决的那个静默直接发钱的口子。
 */
export async function submitApplicationApproval(a: {
  tenantId: string; applicationId: string; operatorId: string; operatorLabel: string;
}): Promise<{ requiredCount: number }> {
  const row = await prisma.promoApplication.findFirst({
    where: { id: a.applicationId, tenantId: a.tenantId },
  });
  if (!row) throw new PromoApplicationError('申请不存在');
  if (row.status !== 'PENDING') throw new PromoApplicationError('这张申请已处理,请刷新后查看');
  if (applicationStaleVerdict(row, new Date())) {
    await sweepStaleApplications(a.tenantId, { ruleId: row.ruleId });
    throw new PromoApplicationError('这张申请已超过 7 天无人审核,已作废');
  }
  const rule = await prisma.promoRule.findFirst({
    where: { id: row.ruleId, tenantId: a.tenantId },
    select: { displayName: true, contentHash: true, spec: true },
  });
  if (!rule) throw new PromoApplicationError('活动不存在');
  // **时间窗闸**(X17b,PO D-724 Q1(a) = 加):这一期不在活动时间内就不送进审批闸 —— 不判的话
  // 运营点「批准发放」照样成功,要等第二个人批了、执行时才失败,白占一次审批。申请单**不改状态**
  // (仍 PENDING,运营可拒绝,或 7 天惰性作废兜底)。与审批执行同一份判定 `applicationWindowRefusal`。
  const parsed = parseRuleSpec(rule.spec);
  // 解析不了就判断不了时间窗 —— fail-closed(执行那一步同样会因解析失败停止发放)。
  if (!parsed.ok) throw new PromoApplicationError('活动配置无法解析,不能提交审批');
  const windowRefusal = applicationWindowRefusal(parsed.spec, row.periodKey, await reportTzOf(a.tenantId));
  if (windowRefusal) throw new PromoApplicationError(windowRefusal);
  const user = await prisma.user.findFirst({
    where: { id: row.userId, tenantId: a.tenantId }, select: { username: true },
  });

  const res = await requireApproval({
    tenantId: a.tenantId,
    actionKey: 'promo.applicationApprove',
    targetId: row.id,
    // 规则内容指纹:挂起期间活动被改了,这条请求作废(与「启用营销活动」同一条口径)。
    targetFingerprint: rule.contentHash,
    payload: {
      applicationId: row.id,
      ruleName: rule.displayName,
      username: user?.username ?? row.userId,
      periodKey: row.periodKey,
      // **金额是快照,执行器原样转交**(PO 2026-09-18 选「按入列那一刻的快照」)。
      // 执行时现算等于「审的是 A、发的是 B」。
      amountCents: row.amountCents.toString(),
    },
    operatorId: a.operatorId,
    operatorLabel: a.operatorLabel,
  });
  // `requireApproval` 返回 null = 不需要审批。这一类**结构上不可能**走到那里
  // (`ALWAYS_REQUIRED_ACTIONS` 下限 1);真走到了说明那道下限被人拆了 —— 宁可报错,不许直接发钱。
  if (!res) throw new PromoApplicationError('活动发放必须经审批,但审批闸没有受理这条请求,已停止');
  await prisma.promoApplication.updateMany({
    where: { id: row.id, status: 'PENDING' },
    data: { status: 'SUBMITTED', approvalRequestId: res.id },
  });
  await writeAudit({
    tenantId: a.tenantId, actorLabel: a.operatorLabel, action: 'promo.application.submit',
    targetType: 'PromoApplication', targetId: row.id,
    metadata: { approvalRequestId: res.id, amountCents: row.amountCents.toString() },
  });
  return { requiredCount: res.requiredCount };
}

export { isApplicationInFlight };
