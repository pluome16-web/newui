import type { JournalType } from '@prisma/client';

// 账变的「类型分组」与「返水到账」口径(纯模块:无 IO、无 server-only,可直接单测)。
//
// 玩家端「交易记录」与后台「会员账变」用**同一组**分组(PRD 2026-10-03-member-funds-and-ledger §0)——
// 各写一份的形态是:玩家选「VIP/返水」看到 3 条,运营选同名筛选看到 5 条,两边代码单看都对。
// 2026-10-03 从 `api/wallet/history/route.ts` 里原样搬来,行为不变。

export type LedgerCategory = 'deposit' | 'withdraw' | 'game' | 'vip' | 'other';

export const LEDGER_CATEGORIES: readonly { key: LedgerCategory; label: string }[] = [
  { key: 'deposit', label: '充值' },
  { key: 'withdraw', label: '提现' },
  { key: 'game', label: '游戏' },
  { key: 'vip', label: 'VIP·返水' },
  { key: 'other', label: '奖励·其它' },
];

/** 「VIP/返水」视图:返水(存量逐笔)+ 返水领取 + 礼金。只认这三个 reason。 */
const VIP_REASONS: readonly string[] = ['rebate', 'rebate_claim', 'vip_reward'];

const TYPES_OF: Record<Exclude<LedgerCategory, 'vip'>, JournalType[]> = {
  deposit: ['DEPOSIT'],
  withdraw: ['WITHDRAWAL'],
  game: ['BET', 'PAYOUT'],
  other: ['ADJUSTMENT'],
};

/** 分组 → 账本筛选条件。认不出的分组 = 不筛(全部)。 */
export function ledgerCategoryFilter(category: string | null | undefined): { types?: JournalType[]; reasons?: string[] } {
  if (category === 'vip') return { types: ['ADJUSTMENT'], reasons: [...VIP_REASONS] };
  if (category && category in TYPES_OF) return { types: [...TYPES_OF[category as Exclude<LedgerCategory, 'vip'>]] };
  return {};
}

/**
 * **「返水已到账」的 reason**(资金汇总只从这里取)。
 *
 * 2026-07-13 起返水是领取制:实时与日结都只记**计提**(`RebateSettlement`),**不入账**;
 * 唯一碰会员余额的是玩家领取 `rebate_claim`。另外三个是存量:`rebate`(领取制之前逐笔入账,07-13 停写)、
 * `rakeback` / `rakeback_claim`(旧返水体系,07-12 退役)。只统计落在**会员余额账户**上的这几种分录。
 *
 * ⚠️ 不能拿上面的 `VIP_REASONS` 顶替 —— 那一组还含 `vip_reward`(礼金),资金汇总里礼金单独一行。
 * ⚠️ 计提里没领的钱算「待领取」(`rebateOverview.claimableCents`),**不进已到账**,否则同一笔算两次。
 */
export const REBATE_CREDIT_REASONS: readonly string[] = ['rebate_claim', 'rebate', 'rakeback', 'rakeback_claim'];
