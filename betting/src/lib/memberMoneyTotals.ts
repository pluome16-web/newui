import 'server-only';
import type { Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { bucketsOf, NET_TXN_TYPES, playerNetCents } from './providerTxnNet';
import { validLotteryBetWhere } from './lotteryValidBet';
import type { MemberMoneyTotals } from './memberFundsSpec';

// 一个会员在给定时间窗里的「钱」合计 —— 玩家端「我的数据 · 累计」、后台用户详情的资金汇总、
// 风险画像三处共用的**唯一口径**(PRD 2026-10-03-member-funds-and-ledger §0)。只读。
//
// 三个游戏来源不能漏:自研写 GameRound,三方**只**写 ProviderTransaction,六合彩写 LotteryBet。
//
// ⚠️ 这里刻意**不算有效投注**:那一项要按场馆系数折算(`rebateAccrual.aggregateDailyTurnover`),
// 而它的引用链会绕回风险画像(rebateAccrual → analyticsEvents → promoSubscribers → promoExecutor
// → riskProfile)。风险画像只要本文件这几个数,所以有效投注由要它的两处(playerStats /
// adminMemberFunds)各自加上 —— 别为了「一次取齐」把它搬进来。

export type { MemberMoneyTotals };

export interface TotalsWindow {
  gte: Date;
  lt: Date;
}

/** 一个会员。**就是批量版传一个人** —— 实现只有一份,列表、详情、玩家端、风险画像结构上恒等。 */
export async function memberMoneyTotals(
  tenant: Pick<Tenant, 'id'>,
  userId: string,
  window: TotalsWindow,
): Promise<MemberMoneyTotals> {
  return (await memberMoneyTotalsMany(tenant, [userId], window)).get(userId)!;
}

/**
 * 一批会员(后台用户列表一页,PRD 2026-10-04-user-list-funds §3.2)。每张表一条 `groupBy userId`,
 * 查询条数不随人数增长。传进来的每个 id 都有一行结果(没有流水的是全 0)。
 * ⚠️ 调用方负责先把 `userIds` 收窄到本租户 —— 这里的租户条件只保证不会算进别家的流水。
 */
export async function memberMoneyTotalsMany(
  tenant: Pick<Tenant, 'id'>,
  userIds: readonly string[],
  window: TotalsWindow,
): Promise<Map<string, MemberMoneyTotals>> {
  const inWindow = { gte: window.gte, lt: window.lt };
  const scope = { tenantId: tenant.id, userId: { in: [...userIds] } };
  const [rounds, provider, lottery, deposits, withdrawals] = await Promise.all([
    prisma.gameRound.groupBy({
      by: ['userId'], _sum: { betAmount: true, payoutAmount: true },
      where: { ...scope, createdAt: inWindow },
    }),
    prisma.providerTransaction.groupBy({
      by: ['userId', 'type'], _sum: { amount: true },
      where: { ...scope, type: { in: [...NET_TXN_TYPES] }, createdAt: inWindow },
    }),
    prisma.lotteryBet.groupBy({
      by: ['userId'], _sum: { amountCents: true, payoutCents: true },
      where: { ...scope, ...validLotteryBetWhere(), createdAt: inWindow },
    }),
    prisma.depositOrder.groupBy({
      by: ['userId'], _sum: { creditedUsdCents: true },
      where: { ...scope, status: 'CREDITED', creditedAt: inWindow },
    }),
    prisma.transaction.groupBy({
      by: ['userId'], _sum: { amount: true },
      where: { ...scope, type: 'WITHDRAWAL', status: 'COMPLETED', createdAt: inWindow },
    }),
  ]);
  const roundsBy = new Map(rounds.map((r) => [r.userId, r._sum]));
  const lotteryBy = new Map(lottery.map((r) => [r.userId, r._sum]));
  const depositBy = new Map(deposits.map((r) => [r.userId, r._sum.creditedUsdCents ?? 0n]));
  const withdrawalBy = new Map(withdrawals.map((r) => [r.userId, r._sum.amount ?? 0n]));
  const providerBy = new Map<string, { type: (typeof provider)[number]['type']; amountCents: bigint }[]>();
  for (const r of provider) {
    const list = providerBy.get(r.userId) ?? [];
    list.push({ type: r.type, amountCents: r._sum.amount ?? 0n });
    providerBy.set(r.userId, list);
  }

  const out = new Map<string, MemberMoneyTotals>();
  for (const userId of userIds) {
    const round = roundsBy.get(userId);
    const lot = lotteryBy.get(userId);
    const providerSums = providerBy.get(userId) ?? [];
    const providerNet = playerNetCents(bucketsOf(providerSums));
    const netCents =
      (round?.payoutAmount ?? 0n) - (round?.betAmount ?? 0n)
      + providerNet
      + (lot?.payoutCents ?? 0n) - (lot?.amountCents ?? 0n);
    const providerBuckets = bucketsOf(providerSums);
    out.set(userId, {
      stakeCents: (round?.betAmount ?? 0n) + providerBuckets.stakeCents + (lot?.amountCents ?? 0n),
      payoutCents: (round?.payoutAmount ?? 0n) + providerBuckets.payoutCents + (lot?.payoutCents ?? 0n),
      netCents,
      depositCents: depositBy.get(userId) ?? 0n,
      completedWithdrawalCents: withdrawalBy.get(userId) ?? 0n,
    });
  }
  return out;
}
