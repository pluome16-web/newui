import 'server-only';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { approveWithdrawal } from './withdrawals';
import { adjustUserBalance } from './adminAdjust';
import { runManualDeposit, executedMetaOf } from './manualDepositRun';
import { manualDepositPayloadSchema, manualDepositSummary, inflowClaimPayloadSchema, inflowClaimSummary } from './manualDepositSpec';
import { executeInflowClaim } from './inflowClaimRun';
import { transitionPromoRule } from './promoRuleAdmin';
import { fromMinorUnits, ACCOUNT_CURRENCY } from './money';
import { APPROVAL_ACTIONS, parseApprovalConfig, type ApprovalActionKey } from './approvalSpec';
import { updateTenantConfig } from './tenant';
import { applyTenantConfigEffects } from './tenantConfigEffects';
import { diffTenantConfig, auditActionFor } from './configAudit';
import { writeAudit } from './audit';
import {
  ControlRelaxError, applyRelaxItems, groupRelaxItemsByDraw, isApprovalConfigPath, mismatchMessage,
  pathMismatches, relaxStoresOf, relaxSummaryText, type PathMismatch, type RelaxItem,
} from './controlRelaxSpec';
import { relaxItemText } from './tenantSaveResult';
import { applyDrawRelax, applyLotteryConfigRelax } from './lotteryConfigStore';
import { executeApprovedVoid } from './lottery';
import { VOID_REASON_MAX } from './lotteryDrawActions';
import { diffLotteryPlays, type LotteryRelaxScope } from './lotteryRelaxSpec';
import { assertEncryptedPayoutSecretOk } from './custody';
import { executeApprovedApplication, failApplication, applicationRuleFingerprint } from './promoApplicationExec';
import { applyReviewedClose, syncReviewOutcome } from './reconExceptions';
import { confirmRegistration } from './merchantWithdrawals';
import {
  KIND_REGISTRY, closeReasonEntryOf, isRegisteredKind, reconDiffView, reconExceptionDiffFingerprint, type ReconCloseReasonCode,
} from './reconExceptionSpec';
import { exceptionsDeepLinkHref } from './reconExceptionDeepLinkSpec';

// 审批闸的**动作注册表**:每类动作怎么校验、怎么给审批人看、批准后调谁。
//
// 一条铁律,违反了整个设计就塌了:
//   **执行器只调既有业务函数,不重写任何判定。**
// 挂起期间目标对象会变(提现被别人驳回、活动被暂停、用户被封)。既有函数里已经有
// 行锁与状态复检,复制一份判定必然漂移 —— 而漂移的形态是「走审批的和不走审批的,
// 账本长得不一样」,报表口径当场分叉且不报错。执行失败不是异常,是正常结局。
//
// 第二条:**execute 里不许出现任何现场编造的参数**。凡是「提交那一刻的人为确认」
// (调余额的 opRef 幂等锚、提现的 ackRisk 风控确认)都在 payload 里,执行器原样转交。
// 现场编造 ackRisk=true 等于替人签字;现场生成 opRef 等于把幂等锚废掉。

export interface ApprovalExecuteContext {
  tenantId: string;
  /** 账本 metadata / sourceMeta 里的 `by`。**是提交人,不是批准人** —— 决定金额和
   *  对象的是他,开关的开合不该让报表口径漂移(PRD §3.9b)。 */
  actorLabel: string;
  requestedBy: string;
  /** 这张单是什么时候提交的(审批单的 `createdAt`)。作废的审计要写「谁、什么时候发起的」。 */
  requestedAt: Date;
}

export interface ActionSummary {
  /** 给审批人的判断材料。一句话不够的动作要把关键数字都摆出来。 */
  text: string;
  /** 跳回原页面看详情。摘要放不下的信息(风控详情、活动 spec)靠它。 */
  href?: string;
}

/** 内核侧看到的动作定义(payload 已被擦成 unknown —— 内核只负责 parse 后原样转交)。 */
export type AnyApprovalActionDef = Omit<ApprovalActionDef<unknown>, 'payloadSchema' | 'execute'> & {
  payloadSchema: z.ZodType<unknown>;
  execute: (ctx: ApprovalExecuteContext, payload: never) => Promise<Record<string, unknown> | undefined>;
};

export interface ApprovalActionDef<T = unknown> {
  key: ApprovalActionKey;
  label: string;
  submitPermission: string;
  targetType: string;
  payloadSchema: z.ZodType<T>;
  summary: (payload: unknown) => ActionSummary;
  /** 目标对象**此刻**的指纹。提交时存一份,批准时比对 —— 变了即作废。
   *  只有「目标自身会变」的动作需要(活动的 spec 会被编辑)。 */
  currentFingerprint?: (tenantId: string, targetId: string) => Promise<string | null>;
  /** 批准后执行。返回值写进 `executedMeta`(如群发实发人数)。
   *  抛错 = 执行被业务拦住,请求转 FAILED 并把 message 显示给人看。 */
  execute: (ctx: ApprovalExecuteContext, payload: T) => Promise<Record<string, unknown> | undefined>;
  /**
   * 驳回落库**之后**由审批内核同步调用(T41):这一类动作的业务对象要跟着驳回当场变化时挂这里(今天只有差错关单:
   * 单子当场退回「处理中」)。**必须幂等** —— 该业务若另有定时兜底,会再调一次同一个函数。
   * 抛错不回滚驳回(驳回已经落库),由内核记日志,交给该业务自己的兜底。
   */
  onRejected?: (ctx: { tenantId: string; targetId: string }) => Promise<void>;
}

const meta = (key: ApprovalActionKey) => {
  const m = APPROVAL_ACTIONS.find((a) => a.key === key)!;
  return { key: m.key, label: m.label, submitPermission: m.submitPermission, targetType: m.targetType };
};

const str = (v: unknown, dflt = '') => (typeof v === 'string' ? v : dflt);

// ── ① 提现放行 ──────────────────────────────────────────────────────────────
const withdrawalPayload = z.object({
  transactionId: z.string(),
  // 展示用快照:审批人要在列表里直接看到批的是谁的多少钱,而不是点进去才知道。
  username: z.string(),
  amountCents: z.string(),
  currency: z.string(),
  network: z.string().nullable(),
  riskFlagged: z.boolean(),
  // **提交那一刻的人为确认**,执行器原样转交。现场编 true = 替人签了风控确认字。
  ackRisk: z.boolean(),
});

const withdrawalApprove: ApprovalActionDef<z.infer<typeof withdrawalPayload>> = {
  ...meta('withdrawal.approve'),
  payloadSchema: withdrawalPayload,
  summary: (p) => {
    const o = p as Record<string, unknown>;
    const amt = fromMinorUnits(BigInt(str(o.amountCents, '0')), str(o.currency, ACCOUNT_CURRENCY));
    const bits = [`放行 ${str(o.username)} 的提现 ${amt} ${str(o.currency)}`];
    if (o.network) bits.push(`链 ${str(o.network)}`);
    if (o.riskFlagged === true) bits.push('⚠️ 风控标记');
    return { text: bits.join(' · '), href: '/admin/withdrawals' };
  },
  execute: async (ctx, p) => {
    // 一行判定都不抄:状态复检、行锁、幂等全在 approveWithdrawal 里。
    // 挂起期间这笔被别人驳回了的话,它会抛「该提现单已处理」—— 正是我们要的结局。
    const r = await approveWithdrawal({
      transactionId: p.transactionId, tenantId: ctx.tenantId,
      actorLabel: ctx.actorLabel, isPlatform: false, ackRisk: p.ackRisk,
    });
    return { status: r.status };
  },
};

// ── ② 调整用户余额 ──────────────────────────────────────────────────────────
const adjustPayload = z.object({
  userId: z.string(),
  username: z.string(),
  currency: z.string(),
  amount: z.string(),
  // 幂等锚。**提交时固化** —— 执行时现生成的话,重复执行会发两次钱。
  opRef: z.string().min(8).max(64),
  reason: z.string().trim().min(1).max(200),
});

const userAdjust: ApprovalActionDef<z.infer<typeof adjustPayload>> = {
  ...meta('user.adjust'),
  payloadSchema: adjustPayload,
  summary: (p) => {
    const o = p as Record<string, unknown>;
    const amt = str(o.amount);
    const dir = amt.startsWith('-') ? '扣减' : '增加';
    return {
      text: `给 ${str(o.username)} ${dir} ${amt.replace('-', '')} ${str(o.currency)} · 原因:${str(o.reason)}`,
      href: '/admin/users',
    };
  },
  execute: async (ctx, p) => {
    // 单笔上限在 adjustUserBalance 里读**执行这一刻**的配置 —— 挂起期间被调低的话,
    // 这里会抛超限,请求转 FAILED。这是 PRD §3.3 闸③要的行为。
    const r = await adjustUserBalance({
      tenantId: ctx.tenantId, userId: p.userId, currency: p.currency, amount: p.amount,
      opRef: p.opRef, reason: p.reason, actorLabel: ctx.actorLabel,
    });
    return { adjusted: r.adjusted, currency: r.currency, duplicated: r.duplicated };
  },
};

// ── ②' 人工入账(2026-08-30 手工补记;2026-09-19 T11 升为统一入口)─────────────────────
// 与「调整用户余额」同一档:凭操作员输入造钱,没有外部凭证在验。五种来源里走审批闸的四种
// (确认到账 法币 / 加密 · 结算导入 · 手工补记)共用这一个动作,payload 带 `source`;**旧 payload(无 source)= 手工补记**。
// 闸关着时行为与改造前一致(直接执行);开着时进待审,批准后由这里执行 —— **只调 `runManualDeposit`,一行判定都不抄**
// (上限读执行这一刻的配置、状态与链上哈希在入账事务的锁内再判,见 `manualDepositRun.ts`)。
const depositManualCredit: ApprovalActionDef<z.infer<typeof manualDepositPayloadSchema>> = {
  ...meta('deposit.manualCredit'),
  payloadSchema: manualDepositPayloadSchema,
  // 审批人要能只看这一句就判断该不该批:补多少、给谁、哪笔单 / 哪个哈希、为什么。
  summary: (p) => manualDepositSummary(p),
  execute: async (ctx, p) => {
    // **上限在执行这一刻复查**(与调额同一条口径):挂起期间被调低的话,这里会抛超限、请求转 FAILED ——
    // 而不是按提交时的旧上限放行。结算导入不过的行跳过并列在结果里,不中断整批。
    const r = await runManualDeposit({ tenantId: ctx.tenantId, actorLabel: ctx.actorLabel }, p);
    return executedMetaOf(r);
  },
};

// ── ③ 启用营销活动 ──────────────────────────────────────────────────────────
const promoPayload = z.object({
  ruleId: z.string(),
  displayName: z.string(),
  triggerKind: z.string(),
});

const promoActivate: ApprovalActionDef<z.infer<typeof promoPayload>> = {
  ...meta('promo.activate'),
  payloadSchema: promoPayload,
  summary: (p) => {
    const o = p as Record<string, unknown>;
    return {
      text: `启用营销活动「${str(o.displayName)}」(触发方式:${str(o.triggerKind)})`,
      href: '/admin/promo-rules',
    };
  },
  // 活动的 spec 会被编辑 —— 这是全站唯一「目标自身会变」的动作。
  // 2c C3 的原教训:「审的是 A、发的是 B,而且不报错」。
  currentFingerprint: async (tenantId, ruleId) => {
    const r = await prisma.promoRule.findFirst({ where: { id: ruleId, tenantId }, select: { contentHash: true } });
    return r?.contentHash ?? null;
  },
  execute: async (ctx, p) => {
    // 状态机判据、预算 fail-closed 闸、版本 bump 全在 transitionPromoRule 里。
    const { rule, progressCleared } = await transitionPromoRule(ctx.tenantId, p.ruleId, 'ACTIVE');
    // **业务审计与直接路径同名同形**(T14,PRD §3.4 第 4 条):走审批时此前只有 `approval.*`,
    // 于是审计页按「谁启用过活动」筛,走了审批的那几条一条都查不到 —— 而那恰恰是最该被查的。
    // 审计写在**执行器**而不是路由里:走审批的这条路根本不经过那个路由。
    await writeAudit({
      tenantId: ctx.tenantId, actorLabel: ctx.actorLabel, action: 'promo_rule.transition',
      targetType: 'PromoRule', targetId: rule.id,
      metadata: { to: rule.status, version: rule.version, progressCleared, via: 'approval' },
    });
    // 清零人数一并回给审批结果:审批链路批准的「恢复」同样会蒸发玩家进度(发现⑳)。
    return { status: rule.status, version: rule.version, progressCleared };
  },
};

// ── ⑥ 放松管控(T13b)────────────────────────────────────────────────────────
// 与别的动作**形状不同**:批的不是一次业务动作,是**一次配置保存里放松的那几个叶子路径**。
// 提交时它们已经被还原成改前值(路由那一侧做的),所以挂起期间配置里仍然是旧值;这里做的是「真的写进去」。
//
// 三条口径:
// ① **逐路径比对改前值,在配置行锁内做**(与提交时读的是同一把锁)——「批的是内容」,粒度改为逐路径。
//    任一项被别人改过 → 抛错 → 引擎把这张单落成 FAILED,文案点名是哪几项、现在是什么值;
// ② **落库后的副作用走共用函数**(`applyTenantConfigEffects`),与直接保存那条路径**同一个函数**。
//    另抄一份的形态是「走审批的放松,缓存没失效、风控档没重算」—— 而闸恰恰是给最该复核的那批改动开的;
// ③ **审计与直接保存同形**:审批配置那张单写 `approval.config`(告警条与「最近一次变更」都读它),
//    其余写 `auditActionFor(changes)` 那一档,都带 `weakened: true`;`via: 'approval'` 标明这笔是批出来的。
const relaxItemSchema = z.object({
  path: z.string().min(1),
  label: z.string(),
  from: z.string(),
  to: z.string(),
  // **「未设」与「值是 undefined」要分得开** —— JSON 序列化会把 undefined 整个丢掉,
  // 所以用显式的 `beforeSet` / `afterSet` 说「那个键在不在」,而不是靠字段缺席去猜。
  beforeSet: z.boolean(),
  before: z.unknown().optional(),
  afterSet: z.boolean(),
  after: z.unknown().optional(),
});

const controlRelaxPayload = z.object({
  items: z.array(relaxItemSchema).min(1),
});

/** 经审批生效的放松,审计要与直接保存**同形**:同一个动作名 + 改前改后 + `weakened` 一族 + `via`。 */
async function writeRelaxAudit(args: {
  ctx: ApprovalExecuteContext; action: string; targetId: string;
  items: readonly RelaxItem[]; changes: ReturnType<typeof diffTenantConfig>; extra?: Record<string, unknown>;
}): Promise<void> {
  await writeAudit({
    tenantId: args.ctx.tenantId,
    actorLabel: args.ctx.actorLabel,
    action: args.action,
    targetType: 'Tenant',
    targetId: args.targetId,
    metadata: {
      summary: `经审批生效的放松管控 ${args.items.length} 项:${args.items.map(relaxItemText).join(';')}`,
      changes: args.changes,
      weakened: true,
      weakenedPaths: args.items.map((i) => i.path),
      weakenedLabels: args.items.map((i) => i.label),
      via: 'approval',
      ...(args.extra ?? {}),
    } as unknown as Prisma.InputJsonValue,
  });
}

/** 六合彩**模板**赔率 / 限额:在 `LotteryConfig` 行的锁内逐路径比对改前值,一致才写。 */
async function executeLotteryConfigRelax(
  ctx: ApprovalExecuteContext, items: RelaxItem[],
): Promise<Record<string, unknown>> {
  const { before, after } = await applyLotteryConfigRelax(ctx.tenantId, items);
  const scope: LotteryRelaxScope = { kind: 'config' };
  await writeRelaxAudit({
    ctx, action: 'lottery.saveConfig', targetId: ctx.tenantId, items,
    changes: diffLotteryPlays(before, after, scope, items),
  });
  return { paths: items.map((i) => i.path) };
}

/**
 * 六合彩**本期**赔率 / 限额:逐期在 `LotteryDraw` 行的锁内比对。
 *
 * **期次已封盘 → 这一期那几项作废并写明**(不是整单失败,PRD §3.3 原文):封盘是时间到了,
 * 不是有人改了内容;整单作废会让同一张单里别的期次跟着连坐。内容被改过仍然是整单作废(由
 * `applyDrawRelax` 抛出来)。全部作废时也算执行完成 —— 结果写进 `executedMeta`,审批列表看得到。
 */
async function executeLotteryDrawRelax(
  ctx: ApprovalExecuteContext, items: RelaxItem[],
): Promise<Record<string, unknown>> {
  const applied: string[] = [];
  const voided: { drawId: string; reason: string }[] = [];
  for (const g of groupRelaxItemsByDraw(items)) {
    const r = await applyDrawRelax(ctx.tenantId, g.drawId, g.items);
    if (!r.ok) {
      voided.push({ drawId: g.drawId, reason: r.reason });
      continue;
    }
    applied.push(...g.items.map((i) => i.path));
    await writeRelaxAudit({
      ctx, action: 'lottery.setDrawOdds', targetId: g.drawId, items: g.items,
      changes: diffLotteryPlays(r.before, r.after, { kind: 'draw', drawId: g.drawId, issue: r.issue }, g.items),
      extra: { issue: r.issue },
    });
  }
  // 作废的那几项也要留痕 —— 否则「批准了但这一期没改成」只活在 executedMeta 里,审计页查不到。
  if (voided.length > 0) {
    await writeAudit({
      tenantId: ctx.tenantId, actorLabel: ctx.actorLabel, action: 'lottery.setDrawOdds.voided',
      targetType: 'Tenant', targetId: ctx.tenantId,
      metadata: { summary: voided.map((v) => v.reason).join(';'), voided } as unknown as Prisma.InputJsonValue,
    });
  }
  return { paths: applied, voided };
}

const controlRelax: ApprovalActionDef<z.infer<typeof controlRelaxPayload>> = {
  ...meta('control.relax'),
  payloadSchema: controlRelaxPayload,
  summary: (p) => {
    const o = p as { items?: RelaxItem[] };
    return { text: relaxSummaryText(o.items ?? []), href: '/admin/approvals' };
  },
  execute: async (ctx, p) => {
    const items = p.items as RelaxItem[];
    // ── 按前缀分派到存放位置(T13c)────────────────────────────────────────────
    // 三处各有各的行锁,而**一张单只许碰一处**:每个提交入口只写自己那一处,混着来的话
    // 「任一项被改过 → 整单作废」就不再成立(前一处已经提交、后一处才发现不对,一半写了一半没写)。
    const stores = relaxStoresOf(items);
    if (stores.length !== 1) {
      throw new ControlRelaxError(`这张申请里的改动分属 ${stores.length} 个存放位置,不能一次执行 —— 请分开提交`);
    }
    if (stores[0] === 'lotteryConfig') return executeLotteryConfigRelax(ctx, items);
    if (stores[0] === 'lotteryDraw') return executeLotteryDrawRelax(ctx, items);
    let before: Record<string, unknown> = {};
    let after: Record<string, unknown> = {};
    let bad: PathMismatch[] = [];
    // 出款密钥那一项的长度闸**在写之前复用一次**(明文只在那一行里存在,既不返回也不记录)。
    for (const it of items) {
      if (it.path === 'custody.payoutSecret' && it.afterSet) assertEncryptedPayoutSecretOk(it.after);
    }
    const updated = await updateTenantConfig(ctx.tenantId, (cfg) => {
      before = structuredClone(cfg);
      // 锁内逐路径比对 —— 比对与写入之间没有别人插得进来的缝。
      bad = pathMismatches(cfg, items);
      if (bad.length > 0) throw new ControlRelaxError(mismatchMessage(bad));
      applyRelaxItems(cfg, items);
      after = structuredClone(cfg);
    });
    const eff = await applyTenantConfigEffects({
      tenant: updated, before, after, actorLabel: ctx.actorLabel,
    });
    const paths = items.map((i) => i.path);
    const changes = diffTenantConfig(before, after, items);
    const onlyApprovalConfig = items.every((i) => isApprovalConfigPath(i.path));
    await writeAudit({
      tenantId: ctx.tenantId,
      actorLabel: ctx.actorLabel,
      action: onlyApprovalConfig ? 'approval.config' : auditActionFor(changes),
      targetType: 'Tenant',
      targetId: ctx.tenantId,
      metadata: {
        summary: `经审批生效的放松管控 ${items.length} 项:${items.map(relaxItemText).join(';')}`,
        changes,
        weakened: true,
        weakenedPaths: paths,
        // 告警条拿得到路径就能翻名字,但六合彩那两类的人话名里有期号(路径里只有 drawId)——
        // 一并记下来,别让告警条去猜(`controlWeakeningFeed` 优先读它)。
        weakenedLabels: items.map((i) => i.label),
        via: 'approval',
        ...(onlyApprovalConfig
          ? {
              before: { enabled: parseApprovalConfig(before.approvals).enabled, required: parseApprovalConfig(before.approvals).required },
              after: { enabled: parseApprovalConfig(after.approvals).enabled, required: parseApprovalConfig(after.approvals).required },
              cancelled: eff.cancelledApprovals,
            }
          : {}),
      } as unknown as Prisma.InputJsonValue,
    });
    return { paths, cancelledApprovals: eff.cancelledApprovals };
  },
};

// ── ⑦ 六合彩封盘后作废(T15)────────────────────────────────────────────────
// 已封盘 / 已录号的期次整期退回本金。并入之前走六合彩自己那套两步确认,现在是引擎里的一个动作
// (**固定开启**:不读租户审批总开关;**批准权限** `lottery.review`)。
//
// 执行器**一行判定都不抄**:期次状态的锁行复检、原子抢占、分批退款、给每个玩家发站内信、
// 业务审计与抢占同事务 —— 全在 `lottery.ts#executeApprovedVoid` → `voidDraw` 里。
// 挂起的这几天里那一期被审核通过 / 已结算 / 已作废的话,复检会抛,引擎把这张单落成「失败」
// 并把原因原样发给提交人 —— 那正是我们要的结局(PRD §3.5)。
const lotteryVoidPayload = z.object({
  drawId: z.string(),
  // 展示用快照:审批人要在列表里直接看到批的是哪一期,而不是点进去才知道。
  issue: z.string(),
  // **提交那一刻写的原因,执行器原样转交** —— 它会原样发给本期所有下过注的玩家。
  // 现场编造等于替发起人写了给玩家的说明(与调余额的 opRef、提现的 ackRisk 同一条纪律)。
  reason: z.string().trim().min(1).max(VOID_REASON_MAX),
});

const lotteryVoid: ApprovalActionDef<z.infer<typeof lotteryVoidPayload>> = {
  ...meta('lottery.void'),
  payloadSchema: lotteryVoidPayload,
  summary: (p) => {
    const o = p as Record<string, unknown>;
    return {
      // 批准人要看到的是**后果**:这一下会把整期的钱退回去并惊动每一个下过注的玩家。
      text: `作废六合彩第 ${str(o.issue)} 期 · 原因:${str(o.reason)} · 将全额退回本期全部注单的本金并通知玩家`,
      href: '/admin/lottery',
    };
  },
  execute: async (ctx, p) => {
    const r = await executeApprovedVoid(ctx.tenantId, p.drawId, {
      reason: p.reason,
      // 账本 / 审计里的操作人记**提交人**(决定作废哪一期、写原因的是他),与别的动作同一条口径。
      actorLabel: ctx.actorLabel,
      requestedBy: ctx.requestedBy,
      requestedAt: ctx.requestedAt,
    });
    return {
      issue: r.issue, refunded: r.refunded, notified: r.notified, notifyFailed: r.notifyFailed,
      profitIfSettledCents: r.profitIfSettledCents == null ? null : String(r.profitIfSettledCents),
      profitNote: r.profitNote,
    };
  },
};

// ── ⑥ 批准活动发放(批 3,PRD 2026-09-18 §3.3C)───────────────────────────────
// 目标是一张 `PromoApplication` —— 玩家点「申请领取」或系统按周期算出名单落下的那张单。
//
// **金额是提交那一刻的快照,执行器原样转交**(PO 2026-09-18 定)。与调余额的 `opRef`、
// 提现的 `ackRisk` 同一条纪律:现场重算等于替审批人改了他批的那个数,而他看到的那个数
// 正是他做判断的依据(「审的是 A、发的是 B,而且不报错」)。
const promoApplicationPayload = z.object({
  applicationId: z.string(),
  // 展示用快照:审批人要在列表里直接看到「给谁、哪一期、多少钱」,而不是点进去才知道。
  ruleName: z.string(),
  username: z.string(),
  periodKey: z.string(),
  amountCents: z.string(),
});

const promoApplicationApprove: ApprovalActionDef<z.infer<typeof promoApplicationPayload>> = {
  ...meta('promo.applicationApprove'),
  payloadSchema: promoApplicationPayload,
  summary: (p) => {
    const o = p as Record<string, unknown>;
    const amt = fromMinorUnits(BigInt(str(o.amountCents, '0')), ACCOUNT_CURRENCY);
    return {
      text: `给 ${str(o.username)} 发放「${str(o.ruleName)}」${amt} ${ACCOUNT_CURRENCY}(周期 ${str(o.periodKey)})`,
      href: '/admin/promo-applications',
    };
  },
  // 活动的 spec 会被编辑 —— 挂起期间改了规则,这条申请作废(与「启用营销活动」同一条口径)。
  currentFingerprint: async (tenantId, targetId) => applicationRuleFingerprint(tenantId, targetId),
  execute: async (ctx, p) => {
    try {
      // 一行发放判定都不抄:预算 fail-closed、总量闸、幂等锚、出款义务全在
      // `promoGrantCore.grantSweepAward` 里,与定时结算走的是**同一个函数**。
      const r = await executeApprovedApplication({
        tenantId: ctx.tenantId, applicationId: p.applicationId, amountCents: BigInt(p.amountCents),
      });
      return { granted: r.granted, deduped: r.deduped };
    } catch (e) {
      // 执行被业务拦住不是异常,是正常结局(预算不足、总量闸满、风控档变高)。
      // **申请单也要跟着落终态并留原因** —— 只让审批请求转 FAILED 的话,那张单会一直
      // 停在「等第二个人批」,而玩家看到的是永远的「审核中」。
      await failApplication(ctx.tenantId, p.applicationId, e instanceof Error ? e.message : '执行失败');
      throw e;
    }
  },
};

// ── ⑧ 商户出金登记(T10e)──────────────────────────────────────────────────────
// (放在 ⑦ 之前:`test/reconCloseReviewImportGuard.test.ts` 按「⑦ 的定义 → 注册表」切片,夹在中间会被当成 ⑦ 的一部分。)
// 由 `merchantWithdrawalRegister.registerMerchantWithdrawal` 提交。**execute 只调
// `merchantWithdrawals.confirmRegistration` 一个函数**:登记行 `PENDING → CONFIRMED`(CAS,只翻待批的;
// 翻不到 → 抛业务错,审批单落 FAILED)。不动钱 —— 生效的登记只在余额粗核判定时从差额里扣掉。
// 不设 `currentFingerprint`:登记行建好后金额 / 时间 / 单号不许改(只追加 + 状态单向),没有「审的是 A、执行的是 B」的空间;
// 登记被作废让位的情形由 execute 的 CAS 挡住。
const merchantWithdrawalPayload = z.object({
  registrationId: z.string(),
  // 展示用快照:审批人在摘要里直接看到通道、金额、出金时刻、单号(登记行不许改,快照与行恒一致)。
  channel: z.string(),
  amountMinor: z.string(),
  currency: z.string(),
  withdrawnAt: z.string(),
  externalRef: z.string(),
  note: z.string().nullable(),
  // 展示用:提交时按租户时区换好的出金时刻(如「2026-09-21 15:00(UTC+8)」)。摘要拿不到租户,
  // 不带这一格的话只能显示 UTC,与登记表单 / 列表按租户时区显示的数字对不上(实机验收时发现)。
  withdrawnAtLabel: z.string().optional(),
});

const merchantWithdrawalRegister: ApprovalActionDef<z.infer<typeof merchantWithdrawalPayload>> = {
  ...meta('recon.merchantWithdrawalRegister'),
  payloadSchema: merchantWithdrawalPayload,
  summary: (p) => {
    const o = p as Record<string, unknown>;
    const currency = str(o.currency);
    let amount = str(o.amountMinor);
    try { amount = `${fromMinorUnits(BigInt(str(o.amountMinor, '0')), currency)} ${currency}`; } catch { /* 旧 payload / 未登记币种:原样显示最小单位 */ }
    const at = str(o.withdrawnAt);
    const when = str(o.withdrawnAtLabel) || (at ? `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC` : '(未知)');
    const note = str(o.note);
    return {
      text: `登记商户出金 · 通道 ${str(o.channel)} · 金额 ${amount}(商户余额实际少掉的数)· 出金时刻 ${when} · 出金单号 ${str(o.externalRef)}${note ? ` · 备注:${note}` : ''}`,
      href: '/admin/reconciliation/fiat?tab=balance',
    };
  },
  execute: async (ctx, p) => {
    const row = await confirmRegistration({ tenantId: ctx.tenantId, registrationId: p.registrationId, actorLabel: ctx.actorLabel });
    return { status: row.status, externalRef: row.externalRef, amountMinor: row.amountMinor.toString(), currency: row.currency };
  },
};

// ── ⑨ 不明来款认领给玩家(T12a)──────────────────────────────────────────────────
// 提交入口 `inflowClaim.submitInflowClaim`(≤ 上限跟总开关;超上限 `force` 强制审批)。**execute 只调认领编排
// `inflowClaimRun.executeInflowClaim` 一个函数**:金额 / 代币 / 哈希在那里按差错单快照现取、与 payload 里给审批人看的那份比对
// (变了 → 作废),入账走 `confirmCryptoDeposit`(哈希锁内再查),入账成功后写回订单号并以「已补入账」关单。
// `approved: true`:走完审批的不再按上限拦(超上限的本来就是要审批才入)。
const reconInflowClaim: ApprovalActionDef<z.infer<typeof inflowClaimPayloadSchema>> = {
  ...meta('recon.inflowClaim'),
  payloadSchema: inflowClaimPayloadSchema,
  summary: (p) => inflowClaimSummary(p),
  execute: async (ctx, p) => {
    // 账本 / 审计里的操作人记**提交人**(选玩家的是他),与别的动作同一条口径。
    const r = await executeInflowClaim({ tenantId: ctx.tenantId, actorLabel: ctx.actorLabel, actorId: ctx.requestedBy }, p, { approved: true });
    return {
      status: r.status, orderId: r.orderId, closed: r.closed, recovered: r.recovered,
      ...(r.closeError ? { closeError: r.closeError } : {}),
    };
  },
};

// ── ⑦ 差错单复核关闭(T30)────────────────────────────────────────────────────
// 判断型关闭命中复核条件(`needsReview`)时,由 `reconCloseReview.closeWithReview` 提交。
// **execute 只调 `reconExceptions.applyReviewedClose` 一个函数,不重写任何判定**
// (顶部两条铁律)——`reviewApprovalId` 不传:`ApprovalExecuteContext` 不带这张审批单自己的
// id,理由与三条结构性保证写在 `applyReviewedClose` 的函数头注释里,这里不重复。
const reconExceptionClosePayload = z.object({
  exceptionId: z.string(),
  reason: z.string(),
  note: z.string(),
  // 展示用快照:审批人要在摘要里直接看到哪个维度/细类、差额多少,不用点进去才知道。
  dimension: z.string(),
  kind: z.string(),
  diffMinor: z.string().nullable(),
  diffUsdCents: z.string().nullable(),
  diffUnit: z.string().nullable(),
  // T41:原币种的小数位(`reconExceptionSpec.reconDiffDecimalsOf`,提交时按单上快照取;代币的链上小数位不在差额三字段里)。
  // 只给摘要换算用;旧 payload 没有这一格 → 原币种一格不显示(美元照常),不影响执行。
  diffDecimals: z.number().int().nullable().optional(),
  // D-448:不追回金额不进 payload——它不是调用方填的数,是「关单那一刻单上的差额」,
  // 批准执行时 `applyReviewedClose` 直接取执行那一刻的 `row.diffMinor`/`row.diffUsdCents` 写,
  // 摘要展示用上面已有的 diffMinor/diffUsdCents(= 提交时的差额,已被差额指纹保证与执行时一致)。
});

const reconExceptionClose: ApprovalActionDef<z.infer<typeof reconExceptionClosePayload>> = {
  ...meta('recon.exceptionClose'),
  payloadSchema: reconExceptionClosePayload,
  summary: (p) => {
    const o = p as Record<string, unknown>;
    const reasonCode = str(o.reason) as ReconCloseReasonCode;
    // 关闭原因登记表只对已登记的码有条目;理论上不会拿到未登记的码(zod 只解析出字符串,
    // 真正的合法性在提交时已经过 `validateCloseInput`),这里兜底原样显示原因码,不让摘要炸掉。
    let label: string = reasonCode;
    try { label = closeReasonEntryOf(reasonCode).label; } catch { /* 未登记的旧 payload */ }
    // T41:差额一律按币种小数位换算后的写法(美元 `-$126.00` 与差错台详情主金额同一字段),不许出现裸的最小单位整数;
    // 细类写中文名(细类登记表 `KIND_REGISTRY` 那一份),不写内部码。
    const diff = reconDiffView({
      diffMinor: str(o.diffMinor) || null, diffUsdCents: str(o.diffUsdCents) || null, diffUnit: str(o.diffUnit) || null,
      decimals: typeof o.diffDecimals === 'number' ? o.diffDecimals : null,
    }).text;
    const kindCode = str(o.kind);
    const kindLabel = isRegisteredKind(kindCode) ? KIND_REGISTRY[kindCode].label : kindCode;
    // D-448:「确认不追回」的不追回金额 = 单上差额,不是另一个可以填的数——摘要里说清楚,
    // 免得审批人以为这是提交人另外填的一个值。
    const unrecoveredLine = reasonCode === 'CONFIRMED_UNRECOVERABLE' ? ` · 不追回金额 = 单上差额 ${diff}` : '';
    return {
      text: `关闭差错单(维度 ${str(o.dimension)} / 细类 ${kindLabel})· 差额 ${diff} · 原因「${label}」${unrecoveredLine} · 说明:${str(o.note)}`,
      // T18:直达差错台这一张(`?id=`,首屏服务端直出、详情自动打开);旧路径已改放对账总览。
      href: exceptionsDeepLinkHref({ id: str(o.exceptionId) || undefined }),
    };
  },
  // 判定口径与 `reconCloseReview.ts` 提交时用的是同一个纯函数——复核期间差额变了,
  // 这里比对不上就直接作废,不会拿旧金额把单子关掉(任务卡第 4 节行为 4)。
  currentFingerprint: async (tenantId, exceptionId) => {
    const row = await prisma.reconException.findFirst({
      where: { id: exceptionId, tenantId }, select: { diffMinor: true, diffUsdCents: true, diffUnit: true },
    });
    if (!row) return null;
    return reconExceptionDiffFingerprint(row);
  },
  execute: async (ctx, p) => {
    // D-448:不追回金额不再从 payload 取——`applyReviewedClose` 内部直接按执行那一刻单上的
    // diffMinor/diffUsdCents 写,这里不传、也传不了。
    const row = await applyReviewedClose({
      tenantId: ctx.tenantId, exceptionId: p.exceptionId, reason: p.reason, note: p.note,
      // 账本 / 审计里的操作人记**提交人**(决定关哪张单、写什么原因的是他),与别的动作同一条口径。
      closedBy: ctx.actorLabel, actor: ctx.requestedBy, actorLabel: ctx.actorLabel,
    });
    return { status: row.status, closeReason: row.closeReason };
  },
  // T41(走查前修复第 3 条):驳回当场把单子退回「处理中」(时间线写驳回原因、通知提交人)——与升级任务兜底同一个
  // 单张同步函数 `syncReviewOutcome`,条件更新保证两处并发时只退回一次。
  onRejected: async (ctx) => { await syncReviewOutcome(ctx.tenantId, ctx.targetId); },
};

// ── 注册表 ──────────────────────────────────────────────────────────────────
// 注册表的值类型放宽成 `AnyApprovalActionDef`:各动作的 payload 类型互不相同,
// 而内核只按「parse → 转交 execute」这一条统一路径走 —— 类型收窄发生在各动作定义处
// (那里 payloadSchema 与 execute 的入参是同一个 zod 推断类型,写错会当场红)。
const REGISTRY: Record<ApprovalActionKey, AnyApprovalActionDef> = {
  'withdrawal.approve': withdrawalApprove as AnyApprovalActionDef,
  'user.adjust': userAdjust as AnyApprovalActionDef,
  'deposit.manualCredit': depositManualCredit as AnyApprovalActionDef,
  'promo.activate': promoActivate as AnyApprovalActionDef,
  'control.relax': controlRelax as AnyApprovalActionDef,
  'lottery.void': lotteryVoid as AnyApprovalActionDef,
  'promo.applicationApprove': promoApplicationApprove as AnyApprovalActionDef,
  'recon.exceptionClose': reconExceptionClose as AnyApprovalActionDef,
  'recon.merchantWithdrawalRegister': merchantWithdrawalRegister as AnyApprovalActionDef,
  'recon.inflowClaim': reconInflowClaim as AnyApprovalActionDef,
};

export function getAction(key: ApprovalActionKey): AnyApprovalActionDef {
  const a = REGISTRY[key];
  if (!a) throw new Error(`未注册的审批动作:${key}`);
  return a;
}

/**
 * 同 `getAction`,但认不出来的键返回 null 而不是抛错。
 * 渲染历史记录(动作类型已下线,如 notification.broadcast / user.passwordReset)时用这个 ——
 * 不能因为某个动作退役了就让整份审批列表崩掉。提交新申请 / 执行已批准的申请仍须用 `getAction`(fail-closed)。
 */
export function tryGetAction(key: string): AnyApprovalActionDef | null {
  return REGISTRY[key as ApprovalActionKey] ?? null;
}

export const REGISTERED_ACTION_KEYS = Object.keys(REGISTRY) as ApprovalActionKey[];
