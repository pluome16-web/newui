import { REBATE_CREDIT_REASONS } from './ledgerCategorySpec';

// /v2「我的 · 数据概览」两列 ——「返水返佣」「彩金优惠」—— 的口径(纯模块:无 IO、无 server-only,单测直接跑)。
// 规格:PRD `docs/prd/2026-12-21-v2-me-two-columns.md` §3.1 归列表(PO D-712 / D-715)。读侧在 `playerRewardCredits.ts`。
//
// 判定只有一句:**这条分录落在玩家本租户 USD 的 `USER` 账户(可用余额)上,它的 `metadata.reason` 属于哪一组**。
// 不读 `RewardGrant` / `BonusGrant` / `VipReward` / `RebateSettlement` 这些域表 —— 同一笔钱在那些表里各记一次,
// 读它们就会数两次(PRD §3.2)。锁定奖金发放落 BONUS 账户、佣金计提落 REFERRAL 账户,天然不在查询面;
// 进钱包的那一刻(`bonus_convert` / `referral_claim`)才算。

export type RewardColumn = 'rebates' | 'promos';

/** 两列在页面上的顺序(设计稿:实际盈亏之后依次是「返水返佣」= `rebates`、「彩金优惠」= `promos`)。
 * 键名刻意不叫 `rebate`:那是一个停写的旧 reason 的名字,同名会让「有没有手抄 reason」这件事查不出来。 */
export const REWARD_COLUMNS: readonly RewardColumn[] = ['rebates', 'promos'];

/**
 * 「返水返佣」= R1 返水领取 + R13a 停写的旧返水(这两样**只许**取自 `REBATE_CREDIT_REASONS`,后台资金汇总「返水到账」同一份)
 * + R2 推广佣金到账 + R8 推广里程碑现金档。
 */
export const REBATE_COLUMN_REASONS: readonly string[] = [...REBATE_CREDIT_REASONS, 'referral_claim', 'referral_milestone'];

/**
 * 「彩金优惠」= R3/R4 活动现金 · R5 运营手动发放现金档(`bonus_grant` 只有落在 USER 上的那种进查询面)· R6 签到 ·
 * R7 VIP 免打码礼金 · R9 亏损返现 · R10 锁定奖金打满转可用(USER 那条 = 实际转入额)· R13b 停写的旧「每日奖励」(指挥官已定,随签到)。
 */
export const BONUS_COLUMN_REASONS: readonly string[] = ['promo_cash', 'bonus_grant', 'checkin', 'vip_reward', 'cashback', 'bonus_convert', 'daily_bonus'];

export const REWARD_COLUMN_REASONS: Readonly<Record<RewardColumn, readonly string[]>> = {
  rebates: REBATE_COLUMN_REASONS,
  promos: BONUS_COLUMN_REASONS,
};

/** 读函数那条查询要圈进来的全部 reason(两列之并)。管理员调整 / 三方促销 / 充值派彩提现都不在里面(R11 / R12 / 末行)。 */
export const REWARD_QUERY_REASONS: readonly string[] = [...REBATE_COLUMN_REASONS, ...BONUS_COLUMN_REASONS];

/** 一个 reason 归哪一列;不归任何一列 = null。 */
export function rewardColumnOf(reason: string | null | undefined): RewardColumn | null {
  if (!reason) return null;
  for (const col of REWARD_COLUMNS) if (REWARD_COLUMN_REASONS[col].includes(reason)) return col;
  return null;
}

/** 一个统计窗口:左闭右开,与 `v2MePeriodWindow` 的返回同形。 */
export type RewardWindow = { gte: Date; lt: Date };

/** 几个窗口的外包络(最早的左界 → 最晚的右界):查询只扫这一段,再按各窗口分别求和。没有窗口 → null(调用方直接给全 0,不查库)。 */
export function rewardOuterWindow(windows: readonly RewardWindow[]): RewardWindow | null {
  if (windows.length === 0) return null;
  let gte = windows[0].gte;
  let lt = windows[0].lt;
  for (const w of windows) {
    if (w.gte < gte) gte = w.gte;
    if (w.lt > lt) lt = w.lt;
  }
  return { gte, lt };
}

export type RewardColumnTotals<K extends string> = Record<RewardColumn, Record<K, bigint>>;

/** 全 0(没有 USER 账户的玩家;也是归桶的起点)。 */
export function zeroRewardTotals<K extends string>(keys: readonly K[]): RewardColumnTotals<K> {
  const zero = () => Object.fromEntries(keys.map((k) => [k, 0n])) as Record<K, bigint>;
  return { rebates: zero(), promos: zero() };
}

/**
 * 查询结果「每个 reason 一行、每个窗口一个带符号合计」→ 两列 × 各窗口。`sums[i]` 对应 `keys[i]`。
 * 不归任何一列的 reason(查询本不该带回来)一律丢掉,不猜它该进哪列。
 * 取**带符号合计**(与后台 `rebateCreditedCents` 同一取法,PRD §3.1 末段):将来有人给这些 reason 写冲正,冲正会把原额抵掉。
 */
export function rewardTotalsFromReasonSums<K extends string>(
  keys: readonly K[],
  rows: readonly { reason: string | null; sums: readonly bigint[] }[],
): RewardColumnTotals<K> {
  const out = zeroRewardTotals(keys);
  for (const r of rows) {
    const col = rewardColumnOf(r.reason);
    if (!col) continue;
    keys.forEach((k, i) => { out[col][k] += BigInt(r.sums[i] ?? 0n); });
  }
  return out;
}
