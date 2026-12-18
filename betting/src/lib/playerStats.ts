import 'server-only';
import { Prisma, type Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { tenantTzOffsetMin } from './tenant';
import { statsPlan, type StatsGranularity, type StatsPeriod } from './playerStatsPeriods';
import { bucketsOf, NET_TXN_TYPES, playerNetCents } from './providerTxnNet';
import { validLotteryBetWhere } from './lotteryValidBet';
import { effectiveTurnoverOf } from './turnoverCoef';
import { venueOfGame } from './venues';
import { gameCodeFor } from './lottery';
import { aggregateDailyTurnover } from './rebateAccrual';
import { pushVoidRowsForUser } from './pushVoidRead';
import { netTurnoverCents } from './roundReversalSpec';
import { memberMoneyTotals, type TotalsWindow } from './memberMoneyTotals';

// 账户总览的「我的数据」。只读聚合，没有任何写入。
//
// 口径：
// · 有效投注 = 自研 + 三方 + 彩票的原始注额，按租户当前有效投注系数折算；三方退款
//   回到原注所在日期扣减。此处复用返水/推广日结的同一组原语，避免三处各算一套。
// · 净输赢 = 派彩 − 投注，不含返水、奖金、返佣与充提。沿用原账户总览口径。
// · 充值 = 已入账充值单 creditedUsdCents，按 creditedAt 归日。
// · 三个游戏来源不能漏：GameRound、ProviderTransaction、LotteryBet。

export interface PlayerStatsPoint {
  key: string;
  label: string;
  betCents: bigint;
  netCents: bigint;
  /** 汇总顶部需要；明细表当前不展示，但与同一时间桶一起计算。 */
  depositCents: bigint;
}

export interface PlayerStats {
  period: StatsPeriod;
  granularity: StatsGranularity;
  fromKey: string;
  toKey: string;
  betCents: bigint;
  netCents: bigint;
  depositCents: bigint;
  series: PlayerStatsPoint[];
}

interface RoundRow {
  bucketKey: string;
  game: string;
  status: 'SETTLED' | 'VOID';
  betCents: bigint;
  payoutCents: bigint;
}

interface ProviderRow {
  bucketKey: string;
  type: string;
  gameCode: string | null;
  amountCents: bigint;
}

interface ProviderRefundRow {
  bucketKey: string;
  gameCode: string | null;
  refundCents: bigint;
}

interface LotteryNetRow {
  bucketKey: string;
  amountCents: bigint;
  payoutCents: bigint;
}

interface LotteryTurnoverRow {
  bucketKey: string;
  lotteryCode: string;
  play: string;
  amountCents: bigint;
}

interface DepositRow {
  bucketKey: string;
  amountCents: bigint;
}

interface TurnoverPair { bet: bigint; refund: bigint }

function add(map: Map<string, bigint>, key: string, cents: bigint): void {
  map.set(key, (map.get(key) ?? 0n) + cents);
}

/**
 * 一次取回整条时间轴需要的聚合行。数据库按「桶 + 游戏/类型」先求和，Node 只处理
 * 几十到几百条聚合结果，不把玩家逐注明细拉进内存。
 */
async function loadSeries(
  tenant: Tenant,
  userId: string,
  period: StatsPeriod,
  now: Date,
): Promise<{ plan: ReturnType<typeof statsPlan>; series: PlayerStatsPoint[] }> {
  const offsetMin = tenantTzOffsetMin(tenant);
  const plan = statsPlan(period, now, offsetMin);
  const bucketPattern = plan.granularity === 'day' ? 'YYYY-MM-DD' : 'YYYY-MM';
  const excludedLottery = validLotteryBetWhere().status.notIn;

  const [roundRows, providerRows, refundRows, lotteryNetRows, lotteryTurnoverRows, depositRows] = await Promise.all([
    prisma.$queryRaw<RoundRow[]>`
      SELECT to_char(g."createdAt" + (${offsetMin} * interval '1 minute'), ${bucketPattern}) AS "bucketKey",
             g."game" AS "game", g."status"::text AS "status",
             COALESCE(SUM(g."betAmount"), 0)::bigint AS "betCents",
             COALESCE(SUM(g."payoutAmount"), 0)::bigint AS "payoutCents"
      FROM "GameRound" g
      WHERE g."tenantId" = ${tenant.id} AND g."userId" = ${userId}
        AND g."createdAt" >= ${plan.seriesStart}::timestamptz AT TIME ZONE 'UTC'
        AND g."createdAt" <  ${plan.seriesEnd}::timestamptz AT TIME ZONE 'UTC'
      GROUP BY 1, g."game", g."status"`,
    prisma.$queryRaw<ProviderRow[]>`
      SELECT to_char(p."createdAt" + (${offsetMin} * interval '1 minute'), ${bucketPattern}) AS "bucketKey",
             p."type" AS "type", p."gameCode" AS "gameCode",
             COALESCE(SUM(p."amount"), 0)::bigint AS "amountCents"
      FROM "ProviderTransaction" p
      WHERE p."tenantId" = ${tenant.id} AND p."userId" = ${userId}
        AND p."type" IN (${Prisma.join([...NET_TXN_TYPES])})
        AND p."createdAt" >= ${plan.seriesStart}::timestamptz AT TIME ZONE 'UTC'
        AND p."createdAt" <  ${plan.seriesEnd}::timestamptz AT TIME ZONE 'UTC'
      GROUP BY 1, p."type", p."gameCode"`,
    // 退款按原 BET 的时间归桶；按退款行到达时间归桶会把次日有效投注扣错。
    prisma.$queryRaw<ProviderRefundRow[]>`
      SELECT to_char(b."createdAt" + (${offsetMin} * interval '1 minute'), ${bucketPattern}) AS "bucketKey",
             b."gameCode" AS "gameCode", COALESCE(SUM(r."amount"), 0)::bigint AS "refundCents"
      FROM "ProviderTransaction" r
      JOIN "ProviderTransaction" b
        ON b."provider" = r."provider" AND b."tenantId" = r."tenantId"
       AND b."userId" = r."userId"
       AND b."txRef" = COALESCE(r."referenceTxRef", r."refundsTxRef")
      WHERE r."tenantId" = ${tenant.id} AND r."userId" = ${userId}
        AND r."type" = 'REFUND' AND b."type" = 'BET'
        AND b."createdAt" >= ${plan.seriesStart}::timestamptz AT TIME ZONE 'UTC'
        AND b."createdAt" <  ${plan.seriesEnd}::timestamptz AT TIME ZONE 'UTC'
      GROUP BY 1, b."gameCode"`,
    // 净输赢沿用原口径：有效注按下注时间归日，派奖回写到原注后仍落在原注日。
    prisma.$queryRaw<LotteryNetRow[]>`
      SELECT to_char(l."createdAt" + (${offsetMin} * interval '1 minute'), ${bucketPattern}) AS "bucketKey",
             COALESCE(SUM(l."amountCents"), 0)::bigint AS "amountCents",
             COALESCE(SUM(l."payoutCents"), 0)::bigint AS "payoutCents"
      FROM "LotteryBet" l
      WHERE l."tenantId" = ${tenant.id} AND l."userId" = ${userId}
        AND l."status"::text NOT IN (${Prisma.join(excludedLottery)})
        AND l."createdAt" >= ${plan.seriesStart}::timestamptz AT TIME ZONE 'UTC'
        AND l."createdAt" <  ${plan.seriesEnd}::timestamptz AT TIME ZONE 'UTC'
      GROUP BY 1`,
    // 有效投注只认已结算赢/输注，按 settledAt 归日，与返水/打码口径一致。
    prisma.$queryRaw<LotteryTurnoverRow[]>`
      SELECT to_char(l."settledAt" + (${offsetMin} * interval '1 minute'), ${bucketPattern}) AS "bucketKey",
             l."lotteryCode" AS "lotteryCode", l."play" AS "play",
             COALESCE(SUM(l."amountCents"), 0)::bigint AS "amountCents"
      FROM "LotteryBet" l
      WHERE l."tenantId" = ${tenant.id} AND l."userId" = ${userId}
        AND l."status"::text IN ('WON', 'LOST')
        AND l."settledAt" >= ${plan.seriesStart}::timestamptz AT TIME ZONE 'UTC'
        AND l."settledAt" <  ${plan.seriesEnd}::timestamptz AT TIME ZONE 'UTC'
      GROUP BY 1, l."lotteryCode", l."play"`,
    prisma.$queryRaw<DepositRow[]>`
      SELECT to_char(d."creditedAt" + (${offsetMin} * interval '1 minute'), ${bucketPattern}) AS "bucketKey",
             COALESCE(SUM(d."creditedUsdCents"), 0)::bigint AS "amountCents"
      FROM "DepositOrder" d
      WHERE d."tenantId" = ${tenant.id} AND d."userId" = ${userId}
        AND d."status" = 'CREDITED'
        AND d."creditedAt" >= ${plan.seriesStart}::timestamptz AT TIME ZONE 'UTC'
        AND d."creditedAt" <  ${plan.seriesEnd}::timestamptz AT TIME ZONE 'UTC'
      GROUP BY 1`,
  ]);

  // 和局退本的局不算有效投注(PRD 2026-10-11-live-push-void)。这一页不经日结内核,要自己减;
  // 按原注那一刻(`betAt`)在租户时区分桶,与上面「退款按原 BET 时间归桶」同口径,不另写 SQL。
  const pushVoidRows = await pushVoidRowsForUser(tenant.id, userId, plan.seriesStart, plan.seriesEnd);
  const bucketOfInstant = (at: Date) => {
    const local = new Date(at.getTime() + offsetMin * 60_000).toISOString();
    return plan.granularity === 'day' ? local.slice(0, 10) : local.slice(0, 7);
  };

  // 场馆归属带缓存，但仍提前并发解析所有不同游戏，避免循环中串行查库。
  const gameKinds = new Map<string, { code: string; kind: 'inhouse' | 'provider' }>();
  const remember = (code: string, kind: 'inhouse' | 'provider') => gameKinds.set(`${kind}:${code}`, { code, kind });
  for (const r of roundRows) remember(r.game, 'inhouse');
  for (const r of providerRows) if (r.type === 'BET' && r.gameCode) remember(r.gameCode, 'provider');
  for (const r of refundRows) if (r.gameCode) remember(r.gameCode, 'provider');
  for (const r of pushVoidRows) remember(r.gameCode, 'provider');
  for (const r of lotteryTurnoverRows) remember(gameCodeFor(r.play, r.lotteryCode), 'inhouse');
  const venueKeyOf = new Map<string, string | null>();
  await Promise.all([...gameKinds.entries()].map(async ([key, game]) => {
    venueKeyOf.set(key, (await venueOfGame(tenant.id, game.code, game.kind))?.key ?? null);
  }));

  // 先按（时间桶，场馆）累计下注与退款，再在同一个桶内相减并夹 0。
  const turnoverByBucket = new Map<string, Map<string, TurnoverPair>>();
  function turnoverPair(bucketKey: string, venueKey: string | null): TurnoverPair | null {
    if (venueKey === null) return null; // 未归属与其它经济规则同向：有效投注 0。
    let venues = turnoverByBucket.get(bucketKey);
    if (!venues) { venues = new Map(); turnoverByBucket.set(bucketKey, venues); }
    let pair = venues.get(venueKey);
    if (!pair) { pair = { bet: 0n, refund: 0n }; venues.set(venueKey, pair); }
    return pair;
  }
  function effective(code: string, kind: 'inhouse' | 'provider', cents: bigint): { venueKey: string | null; cents: bigint } {
    const venueKey = venueKeyOf.get(`${kind}:${code}`) ?? null;
    return { venueKey, cents: effectiveTurnoverOf(tenant.config, code, cents, { venueKey }) };
  }
  for (const r of roundRows) {
    if (r.status !== 'SETTLED') continue;
    const e = effective(r.game, 'inhouse', r.betCents);
    const pair = turnoverPair(r.bucketKey, e.venueKey); if (pair) pair.bet += e.cents;
  }
  for (const r of providerRows) {
    if (r.type !== 'BET' || !r.gameCode) continue;
    const e = effective(r.gameCode, 'provider', r.amountCents);
    const pair = turnoverPair(r.bucketKey, e.venueKey); if (pair) pair.bet += e.cents;
  }
  for (const r of refundRows) {
    if (!r.gameCode) continue;
    const e = effective(r.gameCode, 'provider', r.refundCents);
    const pair = turnoverPair(r.bucketKey, e.venueKey); if (pair) pair.refund += e.cents;
  }
  for (const r of pushVoidRows) {
    const e = effective(r.gameCode, 'provider', r.deductCents);
    const pair = turnoverPair(bucketOfInstant(r.betAt), e.venueKey); if (pair) pair.refund += e.cents;
  }
  for (const r of lotteryTurnoverRows) {
    const code = gameCodeFor(r.play, r.lotteryCode);
    const e = effective(code, 'inhouse', r.amountCents);
    const pair = turnoverPair(r.bucketKey, e.venueKey); if (pair) pair.bet += e.cents;
  }

  const betByBucket = new Map<string, bigint>();
  for (const [bucketKey, venues] of turnoverByBucket) {
    for (const pair of venues.values()) add(betByBucket, bucketKey, netTurnoverCents(pair.bet, pair.refund));
  }

  const netByBucket = new Map<string, bigint>();
  for (const r of roundRows) add(netByBucket, r.bucketKey, r.payoutCents - r.betCents);
  for (const r of lotteryNetRows) add(netByBucket, r.bucketKey, r.payoutCents - r.amountCents);
  const providerByBucket = new Map<string, Map<string, bigint>>();
  for (const r of providerRows) {
    let byType = providerByBucket.get(r.bucketKey);
    if (!byType) { byType = new Map(); providerByBucket.set(r.bucketKey, byType); }
    byType.set(r.type, (byType.get(r.type) ?? 0n) + r.amountCents);
  }
  for (const [bucketKey, byType] of providerByBucket) {
    const providerBucketNet = playerNetCents(bucketsOf([...byType].map(([type, amountCents]) => ({ type, amountCents }))));
    add(netByBucket, bucketKey, providerBucketNet);
  }

  const depositByBucket = new Map<string, bigint>();
  for (const r of depositRows) add(depositByBucket, r.bucketKey, r.amountCents);

  const series = plan.buckets.map((bucket) => ({
    ...bucket,
    betCents: betByBucket.get(bucket.key) ?? 0n,
    netCents: netByBucket.get(bucket.key) ?? 0n,
    depositCents: depositByBucket.get(bucket.key) ?? 0n,
  }));
  return { plan, series };
}

/**
 * 一个会员在时间窗里的**有效投注**(返水口径:原始注额 × 场馆投注系数,未归属场馆的算 0;
 * 三方退款按原注所在日扣减)。玩家端「我的数据」与后台资金汇总共用(PRD 2026-10-03)。
 * **就是批量版传一个人**,实现只有一份。
 */
export async function effectiveBetCents(tenant: Tenant, userId: string, window: TotalsWindow): Promise<bigint> {
  return (await effectiveBetCentsMany(tenant, [userId], window)).get(userId)!;
}

/** 一批会员的有效投注(后台用户列表一页,PRD 2026-10-04-user-list-funds)。每个传进来的 id 都有一行。 */
export async function effectiveBetCentsMany(
  tenant: Tenant,
  userIds: readonly string[],
  window: TotalsWindow,
): Promise<Map<string, bigint>> {
  const turnover = await aggregateDailyTurnover(
    tenant,
    [[window.gte, window.lt]],
    async (gameCode, kind) => {
      const venue = await venueOfGame(tenant.id, gameCode, kind);
      return venue ? { gk: venue.key } : null;
    },
    { userIds },
  );
  const out = new Map<string, bigint>();
  for (const userId of userIds) {
    let betCents = 0n;
    for (const bucket of turnover.get(userId)?.values() ?? []) {
      betCents += netTurnoverCents(bucket.turnover, bucket.refunded);
    }
    out.set(userId, betCents);
  }
  return out;
}

export async function playerStats(tenant: Tenant, userId: string, period: StatsPeriod, now = new Date()): Promise<PlayerStats> {
  const seriesPromise = loadSeries(tenant, userId, period, now);

  // 「累计」顶部三格覆盖全部历史;图仍只画最近 12 个月。钱那几项(净输赢 / 充值)走
  // `memberMoneyTotals` —— 与后台资金汇总、风险画像**同一份口径**(PRD 2026-10-03-member-funds-and-ledger);
  // 有效投注按场馆系数折算,见 `effectiveBetCents`。
  const lifetimePromise = period === 'all' ? (async () => {
    const plan = statsPlan(period, now, tenantTzOffsetMin(tenant));
    const window = { gte: new Date(0), lt: plan.seriesEnd };
    const [money, betCents] = await Promise.all([
      memberMoneyTotals(tenant, userId, window),
      effectiveBetCents(tenant, userId, window),
    ]);
    return { betCents, netCents: money.netCents, depositCents: money.depositCents };
  })() : null;

  const [{ plan, series }, lifetime] = await Promise.all([seriesPromise, lifetimePromise]);
  const recent = series.reduce((sum, point) => ({
    betCents: sum.betCents + point.betCents,
    netCents: sum.netCents + point.netCents,
    depositCents: sum.depositCents + point.depositCents,
  }), { betCents: 0n, netCents: 0n, depositCents: 0n });
  const summary = lifetime ?? recent;

  return {
    period,
    granularity: plan.granularity,
    fromKey: plan.fromKey,
    toKey: plan.toKey,
    ...summary,
    series,
  };
}
