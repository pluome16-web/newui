/**
 * **三方输局补计的判定层**(纯模块:无 IO、无 `server-only` —— 喂数据能跑,纪律 ②ˣ)。
 *
 * PRD `docs/prd/2026-09-15-provider-loss-accrual.md` §3.3。
 *
 * ── 要解决的问题 ──────────────────────────────────────────────────────────
 * cryptogame(全部)与 EliteHubz 的 JILI/JDB **只在派彩时给结算信号**——全输的局
 * 天然不产生任何「整局结算」事件。「每局触发」类活动只订阅这个事件(推广返佣原来也订阅,
 * 2026-09-17 起改按每日有效投注结算、不再读它),而旧返佣恰恰只在净亏(=输)时才发生:**这几家的全输局,推广人一分佣金都拿不到,
 * 「输了才发」类活动永不触发**。本层判定「这一局是不是已经可以确认为『输光了』」,
 * 满足才由 `lossAccrual.ts` 补发一条 `round.settled`(`source: 'lossAccrual'`)。
 *
 * ── 六个条件,一局必须**全部满足**才补计(逐条列出,便于逐条写反例用例)────────
 * ① `settlementSignalOf(provider, vendorCode) === 'payoutOnly'`——只对「不发信号」的
 *    厂牌补计,`explicit` 那档(如 PRGM)已经有独立的完结动词,沉默就是真的对方没发。
 * ② 净投注 > 0——撤光的局(净押注为 0)不该补计,那不是「输」是「没下成」。
 * ③ 局内**没有收到过任何派彩 / 完结回调**(不论是否入账),**且没有已发出的整局结算
 *    事件**(按 `provider + roundRef` 判,不按 txRef——见下方 ⚠️)。BetNSettle 的局
 *    直接排除(D-261:一次回调即结算,永不悬着)。
 * ④ 局**没有被人工作废**。与 ③ 在今天的实现下有重叠(作废写的是 `REFUND` 行,
 *    `pendingRoleOf` 已把它归为「有下文」),但 PRD 把它列为独立条件——**保留成独立
 *    检查**,任何一天「有下文」的判定改了形状,这道闸不会跟着悄悄消失。
 * ⑤ **已到期**:有 `roundSettleTime` 的(cryptogame)→ 复用 `pendingRoundsSpec.
 *    awaitingSettlement` 判「不再等」;没有的(EliteHubz)→ `now ≥ firstBetAt +
 *    pendingRoundHours(provider)`。**两处「到期」定义只应有一份**,所以直接调
 *    既有的悬单判定函数,不在这里另写一遍等价逻辑。
 * ⑥ **到期时刻 ≥ 上线水位**——不回补上线前已到期的局(PO ④)。
 *
 * ⚠️ **为什么条件③按 provider+roundRef 而不按 txRef**:本层补发事件时,`txRef` 传的是
 * 「该局最后一笔 BET 的 txRef」——那本来就是局内已经存在的一笔行。若判定③也按 txRef
 * 对齐,第一轮补计之后这枚 txRef 会立刻出现在事件表里,天然幂等;但 PRD 明确要求
 * 按 provider+roundRef 判(不依赖「补计用的 txRef 恰好是某笔已有行」这个实现细节),
 * 所以数据层查询「有没有已发出的事件」时走的是事件 payload 里的 `provider`+`roundRef`
 * 组合,而不是 txRef 集合交集——两种查法今天结果一致,但语义上更直接、也不依赖
 * 「补计一定复用一笔已有 txRef」这条实现约定。
 */

import { awaitingSettlement } from './pendingRoundsSpec';
import { settlementSignalOf } from './providerCapabilities';

/** 补计容忍时长(小时)。**补计任务的 `backlog` 判据与缺口面板「待补 vs 仍缺口」三档共用这一个常量**——
 *  两处各写一份的形态是「任务说没积压,面板却黄着」,两边代码单看都对。 */
export const LOSS_ACCRUAL_TOLERANCE_HOURS = 1;

/** 候选局的扫描窗口(天)。超过这个天数的下注不再进候选——早就该被处理过或者是数据异常,
 *  与 `pendingRoundsSpec.PENDING_WINDOW_DAYS` 同一条纪律:天花板要明写。 */
export const LOSS_ACCRUAL_WINDOW_DAYS = 30;

/** 一局的判定输入(由数据层聚合出来的干净事实,本层不碰 IO)。 */
export interface LossAccrualCandidate {
  provider: string;
  /** 厂牌码(聚合商下才有;取不到传 null,回落整家档位——与 `settlementSignalOf` 同一条口径)。 */
  vendorCode: string | null;
  /** 净投注(桶):Σ BET − Σ REFUND,已夹到 0(与 `providerTxnNet.stakeForCommissionCents` 同口径)。 */
  netBetCents: bigint;
  /** 局内有没有「有下文」的行(派彩 / 退款 / 收回派彩 / 完结锚 / 任何未登记字面值 / BetNSettle 下注行——
   *  即 `pendingRoundsSpec.closesRound` 命中;与悬单、注单页同一个判据,T08 · D-286)。 */
  hasClosingRow: boolean;
  /** 局内是否已经发出过整局结算事件(按 provider+roundRef,不论 source)。 */
  hasSettledEvent: boolean;
  /** 这一局是不是 BetNSettle 局(D-261,一次回调即结算,永不进待补计)。数据层用
   *  `pendingRoundsSpec.settlesOwnRound` 判 —— 与「有没有下文」里认 BetNSettle 的是同一个函数。 */
  isBetNSettle: boolean;
  /** 局有没有被人工作废(`pendingRoundsSpec.isVoidTxRef` 命中)。 */
  isVoided: boolean;
  /** 对方下发的预定结算时刻(cryptogame `/bet.roundSettleTime`;EliteHubz 没有 → null)。 */
  roundSettleTime: Date | null;
  /** 局内最早一笔下注的时刻。 */
  firstBetAt: Date;
}

export interface LossAccrualContext {
  now: Date;
  /** 平台悬单判定小时数(经 `providerLimitsFor` 按供应商解析好的值)。 */
  pendingRoundHours: number;
  /** 上线水位(`SystemState[provider-loss-accrual:since]`)。**首跑之前不许调用本函数**
   *  ——执行件按 `promoBackfill.windowFor` 同一形状「首次运行只钉水位、不出候选」。 */
  since: Date;
}

export type LossAccrualSkipReason =
  | 'not-payout-only'
  | 'zero-net-bet'
  | 'bet-n-settle'
  | 'has-closing-signal'
  | 'voided'
  | 'not-yet-due'
  | 'before-water-mark';

export interface LossAccrualVerdict {
  accrue: boolean;
  reason: LossAccrualSkipReason | null;
  /** 到期时刻——`accrue:true` 时是补发事件的 `occurredAt`;`accrue:false` 时供
   *  缺口面板算「待补 / 仍缺口 / 上线前到期」三档用(与本层同一份口径,不另算)。 */
  dueAt: Date;
}

/** 这一局的「到期时刻」——有 `roundSettleTime` 用它,没有就是 `firstBetAt + pendingRoundHours`。 */
export function lossAccrualDueAt(c: Pick<LossAccrualCandidate, 'roundSettleTime' | 'firstBetAt'>, pendingRoundHours: number): Date {
  if (c.roundSettleTime) return c.roundSettleTime;
  return new Date(c.firstBetAt.getTime() + pendingRoundHours * 3_600_000);
}

/** 已到期(条件⑤)。有 `roundSettleTime` 时复用 `awaitingSettlement`(两处「到期」定义只许一份)。 */
function isDue(c: LossAccrualCandidate, ctx: LossAccrualContext): boolean {
  if (c.roundSettleTime) {
    return !awaitingSettlement({
      provider: c.provider, vendorCode: c.vendorCode, hasClosing: c.hasClosingRow,
      roundSettleTime: c.roundSettleTime, now: ctx.now,
    });
  }
  return ctx.now.getTime() >= c.firstBetAt.getTime() + ctx.pendingRoundHours * 3_600_000;
}

/** 六个条件逐条判定,给出结论与被卡在哪一条。 */
export function lossAccrualVerdict(c: LossAccrualCandidate, ctx: LossAccrualContext): LossAccrualVerdict {
  const dueAt = lossAccrualDueAt(c, ctx.pendingRoundHours);
  const fail = (reason: LossAccrualSkipReason): LossAccrualVerdict => ({ accrue: false, reason, dueAt });

  // ① 只对「不发信号」的厂牌补计
  if (settlementSignalOf(c.provider, c.vendorCode) !== 'payoutOnly') return fail('not-payout-only');
  // ② 净投注 > 0(撤光的局不算「输」)
  if (c.netBetCents <= 0n) return fail('zero-net-bet');
  // BetNSettle 局直接排除(D-261),排在「有没有下文」之前——它本来就不该被当成「悬着」
  if (c.isBetNSettle) return fail('bet-n-settle');
  // ③ 没有收到过任何派彩/完结回调,也没有已发出的整局结算事件
  if (c.hasClosingRow || c.hasSettledEvent) return fail('has-closing-signal');
  // ④ 没有被人工作废(与③在今天的实现下有重叠,见文件头,保留为独立检查)
  if (c.isVoided) return fail('voided');
  // ⑤ 已到期
  if (!isDue(c, ctx)) return fail('not-yet-due');
  // ⑥ 到期时刻不早于上线水位(不回补上线前已到期的局)
  if (dueAt.getTime() < ctx.since.getTime()) return fail('before-water-mark');

  return { accrue: true, reason: null, dueAt };
}

/**
 * 补计积压判据(与补计任务的 `backlog` 返回值同源,也是缺口面板「待补 vs 仍缺口」的
 * 分界)。一局「已到期但还没补上」超过 `LOSS_ACCRUAL_TOLERANCE_HOURS` 仍未补,
 * 算积压——正常轮次恒为 0(补计任务每 10 分钟跑一轮,1 小时容忍期给它足够的追赶空间)。
 */
export function isLossAccrualBacklog(dueAt: Date, now: Date, toleranceHours = LOSS_ACCRUAL_TOLERANCE_HOURS): boolean {
  return now.getTime() - dueAt.getTime() > toleranceHours * 3_600_000;
}
