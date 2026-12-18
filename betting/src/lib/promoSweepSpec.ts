import { amountFor, riskBandBlocks, type RuleSpec } from './promoRules';
import { conditionsMet, type RuleEvalCtx } from './promoRuleEval';
import { periodCountsForEnrollment, requiresOptIn } from './promoOptInSpec';

/**
 * 周期结算类活动:**「这个候选人这一期够不够格、该拿多少」的唯一判定**(批 3)。
 *
 * ── 为什么要抽出来 ──────────────────────────────────────────────────────────
 * 批 3 之前这套判定只有一个调用点(定时结算的候选人循环),写在循环里没问题。
 * 本批加了**申请制**:玩家自己点「申请领取」时,必须按**同一套**判定算出同一个金额 ——
 * 否则玩家申请到 $50、而定时结算认为他只该拿 $30(或压根不够格),而两处代码单看都对。
 *
 * ── 无 IO ────────────────────────────────────────────────────────────────────
 * 取数留在各自的调用点(定时结算按批取、申请按单人取,两条索引方向不同),
 * 这里只收已经取好的事实。所以守卫能喂真实数据形状跑一遍,而不是 grep 源码(纪律 ②ˣ)。
 *
 * ── 方向一律收紧 ────────────────────────────────────────────────────────────
 * 取不到用户上下文 = 条件不满足;算出来 ≤ 0 = 不发。
 */

export type SweepVerdict =
  | { ok: false; skip: 'risk' | 'optIn' | 'minBasis' | 'condition' | 'zero'; reason: string }
  | { ok: true; amountCents: bigint };

export interface SweepCandidateFacts {
  /** 风控档(`materializedRiskBands` 的结果)。 */
  riskBand: string | null;
  /** 本期净亏等基数(provider 产出)。 */
  basisCents: bigint;
  /** 本期周期起点(`batch.start`)。**绝不在这里按「此刻」重算** —— 那正是 #219 让周返现
   *  按天重发七次的写法。 */
  periodStart: Date;
  /** 本期结束时刻(`batch.end`),条件求值的 `asOf`。 */
  asOf: Date;
  /** 这个人在这条活动上什么时候报的名;没报过 = null(要报名的活动才有意义)。 */
  enrolledAt: Date | null;
  /** 条件求值要用的玩家上下文与账户当前状态(取不到就不传 —— 一律判不满足)。 */
  player: RuleEvalCtx['player'];
  accountState: RuleEvalCtx['accountState'];
}

/**
 * 判一个候选人。**顺序承重**,与定时结算循环里原来的顺序逐条对齐:
 * 风控硬闸 → 报名闸 → 人群门槛 → 条件 → 金额。
 *
 * 换顺序不会报错,只会让拒绝原因变成另一条 —— 而运营正是照那条原因去找开关的。
 */
export function sweepCandidateVerdict(spec: RuleSpec, facts: SweepCandidateFacts): SweepVerdict {
  if (riskBandBlocks(facts.riskBand)) {
    return { ok: false, skip: 'risk', reason: '风控档为高风险,引擎级硬闸不发放' };
  }
  // 要报名的活动:**报名时刻要早于等于本期周期起点** —— 期中报名本期不算,下一期才算
  // (PO 2026-09-13 拍板)。
  if (requiresOptIn(spec) && !periodCountsForEnrollment(facts.enrolledAt, facts.periodStart)) {
    return { ok: false, skip: 'optIn', reason: '这个活动要先点「参与活动」,而且要在本期开始之前参与' };
  }
  // 人群门槛(`trigger.minBasisCents`)。**判据与定时结算那侧的 `applyMinBasis` 同一句**
  // (`basis >= min` 才发),不是 `>`。
  if (spec.trigger.kind === 'sweep' && spec.trigger.minBasisCents != null
      && facts.basisCents < BigInt(spec.trigger.minBasisCents)) {
    return { ok: false, skip: 'minBasis', reason: '本期的金额没有达到这个活动的门槛' };
  }
  if (!conditionsMet(spec.conditions, {
    eventVersion: 1, asOf: facts.asOf, player: facts.player, accountState: facts.accountState,
  })) {
    return { ok: false, skip: 'condition', reason: '不满足这个活动声明的条件' };
  }
  const amountCents = amountFor(spec.actions[0].amount, { basisCents: facts.basisCents, depositIndex: 1 });
  if (amountCents <= 0n) return { ok: false, skip: 'zero', reason: '按这个活动的公式算出来是 0' };
  return { ok: true, amountCents };
}
