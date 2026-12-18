import 'server-only';
import { prisma } from './prisma';

/**
 * 「和局退本认定记录」(`ProviderRoundPushVoid`)的读侧(PRD `docs/prd/2026-10-11-live-push-void.md`)。
 *
 * **为什么单独一个文件**:读它的有日结内核(`rebateAccrual`)、VIP 周期礼金、账户总览、活动出款流水、
 * 实时返水订阅者;写它的 `pushVoid.ts` 又要调共用冲正件(冲正件 → `rebateAccrual`)。读写放一起会成环。
 *
 * 全部查询都带 `tenantId`(隔离红线);金额一律 BigInt 分。
 */

type Users = string | readonly string[] | undefined;
const whoOf = (u: Users) => (u === undefined ? {} : typeof u === 'string' ? { userId: u } : { userId: { in: [...u] } });

/**
 * 日结一侧:窗口 `[start, end)` 内(按**原注那一刻** `betAt` 归)每位玩家 × 游戏**还要额外扣**多少。
 * 与 `refundsByOriginalBetDay` 同一个归日口径、同一个入参形状 —— 两者在同一处被减。
 * 只取 `deductCents > 0` 的(认定后又被取消的那部分已由 REFUND 那一支扣过)。
 */
export async function pushVoidDeductByBetDay(
  tenantId: string, start: Date, end: Date, users?: Users,
): Promise<Array<{ userId: string; gameCode: string; deductCents: bigint }>> {
  const rows = await prisma.providerRoundPushVoid.groupBy({
    by: ['userId', 'gameCode'],
    where: { tenantId, ...whoOf(users), betAt: { gte: start, lt: end }, deductCents: { gt: 0n } },
    _sum: { deductCents: true },
  });
  return rows.map((r) => ({ userId: r.userId, gameCode: r.gameCode, deductCents: r._sum.deductCents ?? 0n }));
}

/** 账户总览「我的数据」:一位玩家在 `[start, end)` 内的认定记录(按原注那一刻分桶由调用方做)。 */
export async function pushVoidRowsForUser(
  tenantId: string, userId: string, start: Date, end: Date,
): Promise<Array<{ betAt: Date; gameCode: string; deductCents: bigint }>> {
  return prisma.providerRoundPushVoid.findMany({
    where: { tenantId, userId, betAt: { gte: start, lt: end }, deductCents: { gt: 0n } },
    select: { betAt: true, gameCode: true, deductCents: true },
  });
}

/**
 * 活动出款流水:`since` 之后一位玩家被认定的局的**原始下注额**合计。
 * 那边的流水只加 BET、本来就不减 REFUND(`promoWithdrawalHolds.turnoverSinceCents`),
 * 所以这里扣的是 `betCents`,不是随取消递减的 `deductCents` —— 用后者的话,认定后又取消的那一注会一次都没扣。
 */
export async function pushVoidBetSinceCents(tenantId: string, userId: string, since: Date): Promise<bigint> {
  const r = await prisma.providerRoundPushVoid.aggregate({
    where: { tenantId, userId, betAt: { gte: since } },
    _sum: { betCents: true },
  });
  return r._sum.betCents ?? 0n;
}

/** 这位玩家的这一局有没有被认定(实时返水计提前、取消路径都要先问这一句)。 */
export async function findPushVoid(
  tenantId: string, provider: string, userId: string, roundKey: string,
): Promise<{ id: string; deductCents: bigint } | null> {
  return prisma.providerRoundPushVoid.findUnique({
    where: { tenantId_provider_userId_roundKey: { tenantId, provider, userId, roundKey } },
    select: { id: true, deductCents: true },
  });
}
