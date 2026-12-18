import 'server-only';
import type { Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { tenantTzOffsetMin } from './tenant';
import { tzDayStartUtc } from './reportWindow';
import { memberMoneyTotalsMany, type TotalsWindow } from './memberMoneyTotals';
import { effectiveBetCentsMany } from './playerStats';
import { rebateOverview } from './rebateClaim';
import { getUserBalances } from './ledger';
import { REBATE_CREDIT_REASONS } from './ledgerCategorySpec';
import { fundsColumn, type FundsColumn } from './memberFundsSpec';

// 后台「资金汇总」的读侧:用户详情(PRD 2026-10-03-member-funds-and-ledger §3.1)与用户列表的资金列
// (PRD 2026-10-04-user-list-funds §3.2)。只读。两处都调 `memberFundsColumns`,一个数只有一种算法。
//
// 两列:「历史累计」= 第一笔到此刻;「今日」= 站点时区今天 0 点到此刻。
// 钱那几项全走 `memberMoneyTotalsMany`(与玩家端「我的数据」、风险画像同一份口径),
// 有效投注走 `effectiveBetCentsMany`(同玩家端)。这里只额外取三样:返水到账、VIP 礼金、当前余额(详情才取)。

export interface MemberFundsSummary {
  lifetime: FundsColumn;
  today: FundsColumn;
  /** 返水计提里还没领的(`rebateOverview.claimableCents`)—— 不进「已到账」,表下小字显示 */
  rebatePendingCents: bigint;
  balances: { currency: string; balance: bigint }[];
  /** 「今日」从这一刻算起(站点时区 0 点),给页面写在表头上 */
  todayStartsAt: Date;
}

/** 会员余额账户上的返水到账合计(只认 `REBATE_CREDIT_REASONS`),按会员分。 */
async function rebateCreditedCents(tenantId: string, userIds: readonly string[], window: TotalsWindow): Promise<Map<string, bigint>> {
  const out = new Map<string, bigint>();
  const accounts = await prisma.account.findMany({
    where: { tenantId, userId: { in: [...userIds] }, type: 'USER' },
    select: { id: true, userId: true },
  });
  if (!accounts.length) return out;
  const ownerOf = new Map(accounts.map((a) => [a.id, a.userId]));
  const rows = await prisma.posting.groupBy({
    by: ['accountId'],
    _sum: { amount: true },
    where: {
      accountId: { in: accounts.map((a) => a.id) },
      createdAt: { gte: window.gte, lt: window.lt },
      journalEntry: {
        tenantId,
        OR: REBATE_CREDIT_REASONS.map((r) => ({ metadata: { path: ['reason'], equals: r } })),
      },
    },
  });
  for (const r of rows) {
    const userId = ownerOf.get(r.accountId);
    if (!userId) continue;
    out.set(userId, (out.get(userId) ?? 0n) + (r._sum.amount ?? 0n));
  }
  return out;
}

/** 已发放的 VIP 礼金合计(含仍需打码才能提的那部分),按发放时间落窗,按会员分。 */
async function vipRewardCents(tenantId: string, userIds: readonly string[], window: TotalsWindow): Promise<Map<string, bigint>> {
  const rows = await prisma.vipReward.groupBy({
    by: ['userId'],
    _sum: { amountCents: true },
    where: { tenantId, userId: { in: [...userIds] }, createdAt: { gte: window.gte, lt: window.lt } },
  });
  return new Map(rows.map((r) => [r.userId, r._sum.amountCents ?? 0n]));
}

/**
 * 一批会员在一个时间窗里的资金汇总那一列 —— 用户详情(传一个人)与用户列表(传一页)**共用这一份**
 * (PRD 2026-10-04-user-list-funds §3.2)。每个传进来的 id 都有一行结果。
 * ⚠️ 调用方负责先把 `userIds` 收窄到本租户。
 */
export async function memberFundsColumns(tenant: Tenant, userIds: readonly string[], window: TotalsWindow): Promise<Map<string, FundsColumn>> {
  const [money, effectiveBet, rebate, vip] = await Promise.all([
    memberMoneyTotalsMany(tenant, userIds, window),
    effectiveBetCentsMany(tenant, userIds, window),
    rebateCreditedCents(tenant.id, userIds, window),
    vipRewardCents(tenant.id, userIds, window),
  ]);
  const out = new Map<string, FundsColumn>();
  for (const userId of userIds) {
    out.set(userId, fundsColumn({
      money: money.get(userId)!,
      effectiveBetCents: effectiveBet.get(userId) ?? 0n,
      rebateCreditedCents: rebate.get(userId) ?? 0n,
      vipRewardCents: vip.get(userId) ?? 0n,
    }));
  }
  return out;
}

/** 列表用:一批会员的「历史累计 + 今日」两列。「今日」= 站点时区今天 0 点到此刻。 */
export async function memberFundsByUser(tenant: Tenant, userIds: readonly string[], now = new Date()) {
  const todayStartsAt = tzDayStartUtc(now, tenantTzOffsetMin(tenant));
  const [lifetime, today] = await Promise.all([
    memberFundsColumns(tenant, userIds, { gte: new Date(0), lt: now }),
    memberFundsColumns(tenant, userIds, { gte: todayStartsAt, lt: now }),
  ]);
  const byUser: Record<string, { lifetime: FundsColumn; today: FundsColumn }> = {};
  for (const userId of userIds) byUser[userId] = { lifetime: lifetime.get(userId)!, today: today.get(userId)! };
  return { todayStartsAt, byUser };
}

export async function memberFundsSummary(tenant: Tenant, userId: string, now = new Date()): Promise<MemberFundsSummary> {
  const [funds, overview, balances] = await Promise.all([
    memberFundsByUser(tenant, [userId], now),
    rebateOverview(tenant, userId),
    getUserBalances(userId, tenant.id),
  ]);
  const { lifetime, today } = funds.byUser[userId];
  return { lifetime, today, rebatePendingCents: overview.claimableCents, balances, todayStartsAt: funds.todayStartsAt };
}
