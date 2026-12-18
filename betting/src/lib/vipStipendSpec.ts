import type { VipTier } from './vipConfig';

// VIP 周/月礼金的**发放判定**(2026-09-05 PRD)。纯层:无 IO、无 server-only,
// 所以四象限 × 两个 0 的语义全部是行为断言(`test/vipStipendGate.test.ts`),不 grep 源码。
//
// ── 规则(PO 裁定,照单执行)──────────────────────────────────────────────
//   本周期新得经验 ≥ 经验门槛 **或** 本周期到账充值 ≥ 充值门槛,**任一满足即发**。
//   **门槛 0 = 这条不启用**(不是不限)。两条都 0 → 恒不发(等价于「该档无礼金」)。
//
// ⚠️ 同一张后台表里 `dailyRebateCapCents` 的 0 是「不限」(`rebate.ts` applyDailyCap)——
//   两种 0 住在同一张表,这里写死语义,后台每列 tooltip 各自说清。
//
// 经验值口径由 `vipRewards.periodXpByUser` 出(按本周期下注行重算,不读 `User.vipXp`);
// 充值口径由 `vipRewards.periodDepositByUser` 出(`DepositOrder` CREDITED 且 creditedAt 落在周期内)。

export type StipendKind = 'weekly' | 'monthly';

export interface StipendThresholds {
  /** 本周期经验门槛(与 xpThresholdCents 同单位);0 = 不启用 */
  xpThresholdCents: bigint;
  /** 本周期到账充值门槛(USD 分);0 = 不启用 */
  depositCents: bigint;
}

export interface StipendGateVerdict {
  /** 发不发 */
  ok: boolean;
  /** 经验这条是否满足(门槛为 0 时恒 false) */
  xpOk: boolean;
  /** 充值这条是否满足(门槛为 0 时恒 false) */
  depOk: boolean;
}

/** 某档某档期(周/月)的两个门槛。 */
export function stipendThresholdsOf(tier: VipTier, kind: StipendKind): StipendThresholds {
  return kind === 'weekly'
    ? { xpThresholdCents: tier.weeklyXpThresholdCents, depositCents: tier.weeklyDepositCents }
    : { xpThresholdCents: tier.monthlyXpThresholdCents, depositCents: tier.monthlyDepositCents };
}

/** 某档某档期的礼金金额(内部标识符沿用 weekly/monthly)。 */
export function stipendAmountOf(tier: VipTier, kind: StipendKind): bigint {
  return kind === 'weekly' ? tier.weeklyCents : tier.monthlyCents;
}

/**
 * 双门槛判定。`xpOk || depOk` 才发;**每条只在门槛 > 0 时参与**。
 *
 * 写成 `threshold > 0n && actual >= threshold` 而不是 `actual >= threshold`:
 * 后者在门槛 0 时 `0 >= 0` 恒真,「0 = 不启用」会静默变成「0 = 无条件发」——
 * 那是全站每个达档玩家每周白拿一笔,而两边代码单看都对。
 */
export function stipendGate(a: {
  thresholds: StipendThresholds;
  periodXpCents: bigint;
  periodDepositCents: bigint;
}): StipendGateVerdict {
  const { xpThresholdCents, depositCents } = a.thresholds;
  const xpOk = xpThresholdCents > 0n && a.periodXpCents >= xpThresholdCents;
  const depOk = depositCents > 0n && a.periodDepositCents >= depositCents;
  return { ok: xpOk || depOk, xpOk, depOk };
}
