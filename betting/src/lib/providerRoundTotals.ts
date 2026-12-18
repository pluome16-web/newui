import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { NET_TXN_TYPES, bucketsOf, stakeForCommissionCents } from './providerTxnNet';

type Client = Prisma.TransactionClient | typeof prisma;

export interface ProviderRoundTotals {
  /** 投注 = Σ BET − Σ REFUND(夹到 0),USD 分。 */
  betTotalCents: bigint;
  /** 派彩 = Σ WIN − Σ WINBACK + Σ CREDIT − Σ ADJUST,USD 分。 */
  winTotalCents: bigint;
  /** 聚合时用的游戏码过滤(调用方再查这一局的行时必须用同一个,否则跨游戏撞号时两边对不上)。 */
  gameCodeFilter: Prisma.ProviderTransactionWhereInput;
}

/**
 * 一局三方游戏的投注 / 派彩合计 —— **整局结算事件**(`providerRoundSettled.emitProviderRoundSettled`)
 * 与**和局退本认定**(`pushVoid.applyPushVoid`)共用,口径只此一份。
 *
 * 为什么单独一个文件(2026-10-12):认定原来挂在派彩事务里、直接用事件算好的两个数;
 * 实测派彩事务因此超时(远端库慢时 5 秒内跑不完冲正),认定挪到派彩之后单独跑 ——
 * 那时要按**当下**的行重算一次(中间可能已被取消 / 重新结算),而重算必须与事件同一个口径。
 */
export async function providerRoundTotals(
  tx: Client,
  r: { provider: string; tenantId: string; userId: string; gameCode: string; rawRoundRef: string },
): Promise<ProviderRoundTotals> {
  const { provider, tenantId, userId, gameCode, rawRoundRef } = r;
  // ⚠️ 2026-09-16(汇流岗会话发现,`scripts/e2e-backfill.ts:129` 证伪过):`gameCode` 不能按
  // 精确等值过滤。它存在的理由是防止「局号可能跨游戏撞号」(`compositeRoundRef: true` 的
  // 供应商 `roundRef` 不是全局唯一),但补漏路径(`promoBackfill.sweepRoundSettled`)喂进来的
  // 局,派彩(WIN)行本身经常**没有** `gameCode`(对方接口偶尔不给这个字段,靠同局的 BET 行
  // 反推)——精确等值把这条 WIN 行自己排除在聚合之外,`winTotalCents` 算成 0,而账面上
  // 这一局明明有派彩。后果不是账本记错(这里只读,不碰余额),是**返佣与活动判定用错误的
  // 净输赢**:净亏被算大(赢的钱不算进净额),该不计的返佣可能被误计;"赢了才发"类活动
  // 该发的不发。
  //
  // 直接放宽成「等于这个 gameCode,或者这一行压根没有 gameCode」看似够了,但第一版这么改
  // 之后自己写的边界证伪(`scripts/e2e-backfill.ts` ③′)当场抓到反例:如果真的撞号(两款
  // 游戏在同一 provider+tenant+user 下用了同一个裸局号),且两局的 WIN 行都缺 gameCode,
  // 放宽会让两局的派彩金额**互相串**——从"漏算"变成"多算",比原 bug 更糟。所以先问一句
  // 「这个局号底下,到底出现过几种不同的 gameCode」:只有 0 种或 1 种(没有真撞号,或者
  // 压根没人写过 gameCode)时才放宽;一旦查到 ≥2 种,说明这个局号确实被多款游戏共用过,
  // 退回精确匹配(宁可这一局重新漏算一次、比原 bug 更稀有,也不许把明确撞号的两局金额混在一起)。
  const distinctCodes = await tx.providerTransaction.findMany({
    where: { provider, tenantId, userId, roundRef: rawRoundRef, gameCode: { not: null } },
    distinct: ['gameCode'], select: { gameCode: true },
  });
  const trulyCollided = new Set(distinctCodes.map((d) => d.gameCode)).size >= 2;
  const sums = await tx.providerTransaction.groupBy({
    by: ['type'],
    where: {
      provider, tenantId, userId, roundRef: rawRoundRef, type: { in: [...NET_TXN_TYPES] },
      ...(trulyCollided ? { gameCode } : { OR: [{ gameCode }, { gameCode: null }] }),
    },
    _sum: { amount: true },
  });
  const buckets = bucketsOf(sums.map((s) => ({ type: s.type, amountCents: s._sum.amount ?? 0n })));
  return {
    betTotalCents: stakeForCommissionCents(buckets),
    winTotalCents: buckets.payoutCents,
    gameCodeFilter: trulyCollided ? { gameCode } : { OR: [{ gameCode }, { gameCode: null }] },
  };
}
