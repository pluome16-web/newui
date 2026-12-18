import { commissionOf } from './referralDailySpec';

/**
 * 玩家推广页「佣金比例」卡片的**展示口径**(纯函数,无 IO)。
 *
 * ⚠️ 勘误(2026-09-17 当日,PO 指出):第一版把大类比例**聚合**成「默认一组 + 例外」,并用三个大数字展示默认那组。
 * 这是错的 —— 各大类的比例在后台**本来就可以各配各的**,当时全一样只是恰好配成了一样。
 * 聚合的形态在大类比例各不相同时会把「大多数分类的比例」说成「你的比例」。
 * 现在的口径:**每个大类各占一行、各写自己的各级比例,不合并、不挑默认**;单独设定过的场馆另列。
 * 所以这里不再有分组函数,页面直接按接口给的顺序逐行渲染。
 *
 * 算例用结算同一个 `commissionOf`,不在页面里自己乘除 —— 各算一遍的形态是
 * 「页面说 $10.00、到账按另一个舍入记」。
 */

/** 一行比例。`perWan` 是各级比例的万分比整数(已含活动加成),`levels` 是同序的展示串。 */
export interface RateLine { key: string; label: string; levels: string[]; perWan: number[] }

/** 算例用的有效投注:$1,000(分)。 */
export const EXAMPLE_TURNOVER_CENTS = 100_000n;

/** 算例:1 级好友某天有效投注 $1,000 时,次日到账多少(分)。与结算同一个 `commissionOf`。 */
export function exampleCommissionCents(firstLevelPerWan: number): bigint {
  return commissionOf(EXAMPLE_TURNOVER_CENTS, firstLevelPerWan);
}

/**
 * 算例挂在**一个具体的大类**上(比例各不相同时,不指明分类的算例没有意义):
 * 取表里第一个 1 级比例 > 0 的大类。没有这样的大类(只配了 2、3 级)时不给算例。
 */
export function referralRateExample(categories: readonly RateLine[]): { label: string; cents: bigint } | null {
  const row = categories.find((c) => (c.perWan[0] ?? 0) > 0);
  return row ? { label: row.label, cents: exampleCommissionCents(row.perWan[0]) } : null;
}
