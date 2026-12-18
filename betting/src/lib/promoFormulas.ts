// 发放金额公式 —— 纯函数,无 IO、无 Prisma 依赖,可直接单测。
//
// 从 campaigns.ts 抽出:营销体系重构(PRD 2026-07-19-promo-engine)阶段 0 要求
// 在动任何重构代码之前先把现有发放行为固化成基线(test/promoFormulas.test.ts
// 的 fixture 矩阵),否则重构后没有可比对象。L3 规则引擎的 DSL 金额公式将对着
// 同一组 fixture 断言等价(PRD §3.6 第 1 层等价验证)。
//
// 入参用最小结构接口而非 Prisma 的 CampaignGetPayload:调用方传 Campaign 行即可
// (结构兼容),测试则可直接构造字面量。

import type { DepositScope, DepositRewardMode, WageringBasis } from '@prisma/client';

export interface Tier {
  minCents: number;
  bonusCents: number;
}

/** depositBonusCents 需要的字段(Campaign 行的子集)。 */
export interface DepositBonusTerms {
  // 用 Prisma 枚举而非裸 string:保留编译期拼写保护(枚举运行时就是同名字符串,
  // 测试仍可直接传字面量)。两者在 Campaign 上都是 nullable(仅 DEPOSIT 类活动才填)。
  depositScope: DepositScope | null;
  rewardMode: DepositRewardMode | null;
  ladder?: unknown; // number[](FIRST_N 按笔序取百分比)
  tiers?: unknown; // Tier[](TIERED 按金额取最高命中档)
  matchPercent?: number | null;
  maxBonusCents?: bigint | null;
}

/** wageringRequiredCents 需要的字段。 */
export interface WageringTerms {
  wageringMultiplier: number;
  wageringBasis: WageringBasis;
}

function capBonus(maxBonusCents: bigint | null | undefined, amount: bigint): bigint {
  return maxBonusCents != null && amount > maxBonusCents ? maxBonusCents : amount;
}

// Bonus amount for a deposit campaign given the credited deposit + the user's
// deposit index (1-based, for FIRST_N). Returns 0 = no grant.
export function depositBonusCents(c: DepositBonusTerms, depositCents: bigint, depositIndex: number): bigint {
  // 前N笔递减: percent comes from the ladder by deposit index.
  if (c.depositScope === 'FIRST_N') {
    const ladder = (c.ladder as number[] | null) ?? [];
    const pct = depositIndex >= 1 && depositIndex <= ladder.length ? ladder[depositIndex - 1] : 0;
    if (!pct || pct <= 0) return 0n;
    return capBonus(c.maxBonusCents, (depositCents * BigInt(Math.round(pct))) / 100n);
  }
  if (c.rewardMode === 'TIERED') {
    const tiers = ((c.tiers as Tier[] | null) ?? []).slice().sort((a, b) => a.minCents - b.minCents);
    let bonus = 0n;
    for (const t of tiers) if (depositCents >= BigInt(t.minCents)) bonus = BigInt(t.bonusCents);
    return bonus;
  }
  // PERCENT
  return capBonus(c.maxBonusCents, (depositCents * BigInt(c.matchPercent ?? 0)) / 100n);
}

// Wagering target = basis × multiplier, where basis depends on wageringBasis.
export function wageringRequiredCents(c: WageringTerms, bonusCents: bigint, depositCents: bigint): bigint {
  const mult = BigInt(Math.max(1, c.wageringMultiplier));
  switch (c.wageringBasis) {
    case 'DEPOSIT': return depositCents * mult;
    case 'DEPOSIT_PLUS_BONUS': return (depositCents + bonusCents) * mult;
    default: return bonusCents * mult; // BONUS
  }
}
