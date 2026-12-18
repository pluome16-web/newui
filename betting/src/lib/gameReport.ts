import 'server-only';
import { Prisma, type Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { tenantTzOffsetMin } from './tenant';
import { dateRangeToUtc } from './fundsListSpec';
import { ACCOUNT_CURRENCY } from './money';
import { sqlSignedAmount } from './providerTxnNet';
import { LOTTERY_BET_EXCLUDED } from './lotteryValidBet';
import { gameCodeFor } from './lottery';
import { playLabel } from './lotteryRelaxSpec';
import { minigameMeta } from './minigameConfig';
import { getGameDef } from '@/games/registry';
import { listVenues, venueOfGame, type VenueRecord } from './venues';
import {
  buildGameReport, type GameDayStat, type GameReportGroupInfo, type GameReportResult, type GroupDayCost,
} from './gameReportSpec';

// 「游戏报表」的取数(PRD 2026-10-05-game-report §3.2)。只读,每条查询都带 `tenantId`。
//
// ── 归日:一注的投注与派彩都算在**下注那天**(站点时区)────────────────────────
// 自研 / 六合彩 / 小游戏:一行注单就是一注,按它的 `createdAt`。
// 三方:流水按局折叠(折叠键与「游戏注单」页同一个:provider, userId, gameCode, COALESCE(roundRef, txRef)),
// 一局按它**最早一笔下注**的时刻定日(没有下注行的局取最早一笔流水),派彩跟着那一局走。
// 两步写法照 `providerRoundsSql`:候选局按下界预筛(下注在窗口内的局,必有一笔流水 ≥ 窗口起点),
// 再对候选局的**全部**流水聚合 —— 上界不能下推,否则窗口末尾下注、次日派彩的局会少算派彩。
//
// ── 子游戏键(带来源前缀,四个来源互不相撞)────────────────────────────────────
//   g:<游戏码>(自研)· p:<三方游戏码> · l:<彩种码>:<玩法> · m:<小游戏码>
//
// ⚠️ 每个时间边界都写 `::timestamptz AT TIME ZONE 'UTC'`(`createdAt` 是无时区列,见 `providerRoundsSql` 文件头)。

export type GameReport = GameReportResult & { from: string; to: string };

/** 旧口径的分界:2026-09-07 之前的返水计提用的是旧分组键(按游戏码 / 厂商 / 一级 / default),不是场馆 key。 */
const VENUE_SPLIT_DAY = '2026-09-07';

interface DayRow { day: string; code: string; bets: number; stake: bigint; payout: bigint }

export async function gameReport(tenant: Tenant, range: { from: string; to: string }): Promise<GameReport> {
  const tenantId = tenant.id;
  const tz = tenantTzOffsetMin(tenant);
  const w = dateRangeToUtc(range.from, range.to, tz);
  const gte = w.gte!;
  const lt = w.lt!;
  const dayExpr = (col: string) => Prisma.raw(`to_char(${col} + make_interval(mins => ${Math.trunc(tz)}), 'YYYY-MM-DD')`);

  const [inhouse, provider, lottery, mini, rebates, commissions, legacyCommission, venues] = await Promise.all([
    prisma.$queryRaw<DayRow[]>`
      SELECT ${dayExpr('r."createdAt"')} AS day, r."game" AS code, COUNT(*)::int AS bets,
             COALESCE(SUM(r."betAmount"), 0)::bigint AS stake, COALESCE(SUM(r."payoutAmount"), 0)::bigint AS payout
      FROM "GameRound" r
      WHERE r."tenantId" = ${tenantId} AND r."status" = 'SETTLED' AND r."currency" = ${ACCOUNT_CURRENCY}
        AND r."createdAt" >= ${gte}::timestamptz AT TIME ZONE 'UTC' AND r."createdAt" < ${lt}::timestamptz AT TIME ZONE 'UTC'
      GROUP BY 1, 2`,
    prisma.$queryRaw<DayRow[]>`
      WITH cand AS (
        SELECT DISTINCT c."provider", c."userId", c."gameCode", COALESCE(c."roundRef", c."txRef") AS rk
        FROM "ProviderTransaction" c
        WHERE c."tenantId" = ${tenantId} AND c."currency" = ${ACCOUNT_CURRENCY}
          AND c."createdAt" >= ${gte}::timestamptz AT TIME ZONE 'UTC'
      ), rounds AS (
        SELECT t."gameCode" AS code,
               COALESCE(MIN(t."createdAt") FILTER (WHERE t."type" = 'BET'), MIN(t."createdAt")) AS bet_at,
               COALESCE(SUM(${Prisma.raw(sqlSignedAmount('t', 'stake'))}), 0)::bigint AS stake,
               COALESCE(SUM(${Prisma.raw(sqlSignedAmount('t', 'payout'))}), 0)::bigint AS payout
        FROM "ProviderTransaction" t
        JOIN cand ON cand."provider" = t."provider" AND cand."userId" = t."userId"
                 AND cand."gameCode" IS NOT DISTINCT FROM t."gameCode" AND cand.rk = COALESCE(t."roundRef", t."txRef")
        WHERE t."tenantId" = ${tenantId} AND t."currency" = ${ACCOUNT_CURRENCY}
        GROUP BY t."provider", t."userId", t."gameCode", COALESCE(t."roundRef", t."txRef")
      )
      SELECT ${dayExpr('rounds.bet_at')} AS day, COALESCE(rounds.code, '') AS code, COUNT(*)::int AS bets,
             COALESCE(SUM(rounds.stake), 0)::bigint AS stake, COALESCE(SUM(rounds.payout), 0)::bigint AS payout
      FROM rounds
      WHERE rounds.bet_at >= ${gte}::timestamptz AT TIME ZONE 'UTC' AND rounds.bet_at < ${lt}::timestamptz AT TIME ZONE 'UTC'
      GROUP BY 1, 2`,
    // 六合彩:只算有效注 —— 被排除的状态取自 `lotteryValidBet` 的全集表,这里不手写状态清单。
    prisma.$queryRaw<DayRow[]>`
      SELECT ${dayExpr('b."createdAt"')} AS day, b."lotteryCode" || ':' || b."play" AS code, COUNT(*)::int AS bets,
             COALESCE(SUM(b."amountCents"), 0)::bigint AS stake, COALESCE(SUM(b."payoutCents"), 0)::bigint AS payout
      FROM "LotteryBet" b
      WHERE b."tenantId" = ${tenantId} AND b."currency" = ${ACCOUNT_CURRENCY}
        AND b."status"::text <> ALL(${[...LOTTERY_BET_EXCLUDED]}::text[])
        AND b."createdAt" >= ${gte}::timestamptz AT TIME ZONE 'UTC' AND b."createdAt" < ${lt}::timestamptz AT TIME ZONE 'UTC'
      GROUP BY 1, 2`,
    prisma.$queryRaw<DayRow[]>`
      SELECT ${dayExpr('m."createdAt"')} AS day, m."game" AS code, COUNT(*)::int AS bets,
             COALESCE(SUM(m."betAmount"), 0)::bigint AS stake, COALESCE(SUM(m."payoutAmount"), 0)::bigint AS payout
      FROM "MiniGameRound" m
      WHERE m."tenantId" = ${tenantId} AND m."currency" = ${ACCOUNT_CURRENCY}
        AND m."createdAt" >= ${gte}::timestamptz AT TIME ZONE 'UTC' AND m."createdAt" < ${lt}::timestamptz AT TIME ZONE 'UTC'
      GROUP BY 1, 2`,
    // 返水成本 = 计提额(平台已承诺的,含玩家还没领的),按计提记录上的场馆 key × 归属日。
    prisma.rebateSettlement.groupBy({
      by: ['groupKey', 'groupName', 'dateKey'],
      where: { tenantId, dateKey: { gte: range.from, lte: range.to } },
      _sum: { rebateCents: true },
    }),
    // 推广佣金 = 日结额(含活动加成),按日结记录上的场馆 key × 归属日。
    prisma.referralDailyEarning.groupBy({
      by: ['venueKey', 'venueName', 'dateKey'],
      where: { tenantId, currency: ACCOUNT_CURRENCY, dateKey: { gte: range.from, lte: range.to } },
      _sum: { amountCents: true },
    }),
    // 2026-09-17 之前的逐局旧表:没有场馆,整笔归「旧口径」。
    prisma.referralEarning.aggregate({
      where: { tenantId, currency: ACCOUNT_CURRENCY, createdAt: { gte, lt } },
      _sum: { amount: true },
    }),
    listVenues(tenantId),
  ]);

  // ── 子游戏 → 组 ──────────────────────────────────────────────────────────────
  const groups = new Map<string, GameReportGroupInfo>();
  const venueByKey = new Map(venues.map((v) => [v.key, v]));
  const venueGroup = (v: VenueRecord) => {
    const id = `v:${v.key}`;
    if (!groups.has(id)) {
      groups.set(id, v.enabled
        ? { id, kind: 'venue', name: v.name, feeRateBps: v.feeRateBps }
        : { id, kind: 'disabledVenue', name: `${v.name}(已停用)`, feeRateBps: null });
    }
    return id;
  };
  const special = (id: 'unassigned' | 'minigame' | 'legacy') => {
    if (!groups.has(id)) {
      groups.set(id, {
        id, kind: id, feeRateBps: null,
        name: id === 'unassigned' ? '未归属场馆' : id === 'minigame' ? '营销小游戏' : '旧口径(未分场馆)',
      });
    }
    return id;
  };

  const providerCodes = [...new Set(provider.map((r) => r.code).filter(Boolean))];
  const providerNames = providerCodes.length
    ? new Map((await prisma.providerGame.findMany({ where: { code: { in: providerCodes } }, select: { code: true, name: true } }))
      .map((g) => [g.code, g.name]))
    : new Map<string, string>();

  const games = new Map<string, { groupId: string; name: string }>();
  const stats: GameDayStat[] = [];
  // 同一款游戏只解析一次归属(一次请求内);逐款查是 `venueOfGame` 的既有写法,条数 = 本期出现过的游戏数。
  const resolveOnce = new Map<string, Promise<VenueRecord | null>>();
  const venueFor = (code: string, kind: 'inhouse' | 'provider') => {
    const k = `${kind}:${code}`;
    if (!resolveOnce.has(k)) resolveOnce.set(k, venueOfGame(tenantId, code, kind));
    return resolveOnce.get(k)!;
  };
  const place = async (key: string, name: string, venue: Promise<VenueRecord | null> | null, rows: DayRow[]) => {
    if (!games.has(key)) {
      const v = venue ? await venue : null;
      games.set(key, { groupId: venue === null ? special('minigame') : v ? (v.enabled ? venueGroup(v) : special('unassigned')) : special('unassigned'), name });
    }
    for (const r of rows) stats.push({ day: r.day, key, bets: r.bets, stakeCents: BigInt(r.stake), payoutCents: BigInt(r.payout) });
  };
  const byCode = (rows: DayRow[]) => {
    const m = new Map<string, DayRow[]>();
    for (const r of rows) m.set(r.code, [...(m.get(r.code) ?? []), r]);
    return m;
  };
  for (const [code, rows] of byCode(inhouse)) await place(`g:${code}`, getGameDef(code)?.name ?? code, venueFor(code, 'inhouse'), rows);
  for (const [code, rows] of byCode(provider)) await place(`p:${code}`, providerNames.get(code) ?? (code || '(无游戏码)'), venueFor(code, 'provider'), rows);
  for (const [code, rows] of byCode(lottery)) {
    const [lotteryCode, play] = [code.slice(0, code.indexOf(':')), code.slice(code.indexOf(':') + 1)];
    await place(`l:${code}`, playLabel(play), venueFor(gameCodeFor(play, lotteryCode), 'inhouse'), rows);
  }
  for (const [code, rows] of byCode(mini)) await place(`m:${code}`, minigameMeta(code)?.name ?? code, null, rows);

  // ── 成本 → 组(每一笔都有落点,不丢:PRD §3.2「对不上当前场馆的成本」)────────────
  const costGroup = (venueKey: string, snapshotName: string, day: string): string => {
    const v = venueByKey.get(venueKey);
    if (v) return venueGroup(v);
    if (day < VENUE_SPLIT_DAY) return special('legacy');
    const id = `d:${venueKey}`;
    if (!groups.has(id)) groups.set(id, { id, kind: 'deletedVenue', name: `${snapshotName}(已删除)`, feeRateBps: null });
    return id;
  };
  const costs: GroupDayCost[] = [];
  for (const r of rebates) {
    const venueKey = r.groupKey.replace(/^(rt|dy):/, '');
    costs.push({ groupId: costGroup(venueKey, r.groupName, r.dateKey), day: r.dateKey, rebateCents: r._sum.rebateCents ?? 0n, commissionCents: 0n });
  }
  for (const r of commissions) {
    costs.push({ groupId: costGroup(r.venueKey, r.venueName, r.dateKey), day: r.dateKey, rebateCents: 0n, commissionCents: r._sum.amountCents ?? 0n });
  }
  const legacyAmount = legacyCommission._sum.amount ?? 0n;
  if (legacyAmount !== 0n) costs.push({ groupId: special('legacy'), day: range.from, rebateCents: 0n, commissionCents: legacyAmount });

  // ── 去重人数:按子游戏、按组、全站各一个数(一条查询,GROUPING SETS)──────────────
  const users = await distinctUsers(tenantId, gte, lt, games);

  return { from: range.from, to: range.to, ...buildGameReport({ games, groups, stats, costs, users }) };
}

/** 去重人数。四个来源并成一张(玩家, 子游戏键)表,再按子游戏 / 组 / 全站去重计数。三方按下注行算(下注日)。 */
async function distinctUsers(
  tenantId: string, gte: Date, lt: Date, games: ReadonlyMap<string, { groupId: string }>,
): Promise<{ byGame: Map<string, number>; byGroup: Map<string, number>; total: number }> {
  const keys = [...games.keys()];
  const byGame = new Map<string, number>();
  const byGroup = new Map<string, number>();
  if (keys.length === 0) return { byGame, byGroup, total: 0 };
  const grps = keys.map((k) => games.get(k)!.groupId);
  const rows = await prisma.$queryRaw<Array<{ grp: string | null; key: string | null; n: number }>>`
    WITH bets AS (
      SELECT r."userId", 'g:' || r."game" AS key FROM "GameRound" r
      WHERE r."tenantId" = ${tenantId} AND r."status" = 'SETTLED' AND r."currency" = ${ACCOUNT_CURRENCY}
        AND r."createdAt" >= ${gte}::timestamptz AT TIME ZONE 'UTC' AND r."createdAt" < ${lt}::timestamptz AT TIME ZONE 'UTC'
      UNION ALL
      SELECT t."userId", 'p:' || COALESCE(t."gameCode", '') FROM "ProviderTransaction" t
      WHERE t."tenantId" = ${tenantId} AND t."type" = 'BET' AND t."currency" = ${ACCOUNT_CURRENCY}
        AND t."createdAt" >= ${gte}::timestamptz AT TIME ZONE 'UTC' AND t."createdAt" < ${lt}::timestamptz AT TIME ZONE 'UTC'
      UNION ALL
      SELECT b."userId", 'l:' || b."lotteryCode" || ':' || b."play" FROM "LotteryBet" b
      WHERE b."tenantId" = ${tenantId} AND b."currency" = ${ACCOUNT_CURRENCY}
        AND b."status"::text <> ALL(${[...LOTTERY_BET_EXCLUDED]}::text[])
        AND b."createdAt" >= ${gte}::timestamptz AT TIME ZONE 'UTC' AND b."createdAt" < ${lt}::timestamptz AT TIME ZONE 'UTC'
      UNION ALL
      SELECT m."userId", 'm:' || m."game" FROM "MiniGameRound" m
      WHERE m."tenantId" = ${tenantId} AND m."currency" = ${ACCOUNT_CURRENCY}
        AND m."createdAt" >= ${gte}::timestamptz AT TIME ZONE 'UTC' AND m."createdAt" < ${lt}::timestamptz AT TIME ZONE 'UTC'
    )
    SELECT map.grp, map.key, COUNT(DISTINCT bets."userId")::int AS n
    FROM bets JOIN unnest(${keys}::text[], ${grps}::text[]) AS map(key, grp) ON map.key = bets.key
    GROUP BY GROUPING SETS ((map.grp, map.key), (map.grp), ())`;
  let total = 0;
  for (const r of rows) {
    if (r.grp && r.key) byGame.set(r.key, r.n);
    else if (r.grp) byGroup.set(r.grp, r.n);
    else total = r.n;
  }
  return { byGame, byGroup, total };
}
