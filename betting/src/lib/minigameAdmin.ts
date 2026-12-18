import 'server-only';
import { prisma } from './prisma';
import { tzWindowStartUtc } from './reportWindow';
import { tenantDayKey } from './cashbackPeriods';
import { minigameMeta, isMinigameCode } from './minigameConfig';

// 后台「营销 → 小游戏」的读侧(PRD `2026-09-19-minigames-wheel-chohan` §3.6)。
// 数据全部取自 `MiniGameRound`,租户作用域由调用方从会话传入(`adminScope`),不信参数。
// 日期按**租户时区**切日(ADR-42),与经营报表同一个窗口函数。

/** 时间窗只许这几档:局表 180 天后清理,再长就是半截数据。 */
export const MINIGAME_STAT_WINDOWS = [7, 30, 90, 180] as const;

export function parseStatDays(v: string | null): number {
  const n = Number(v);
  return (MINIGAME_STAT_WINDOWS as readonly number[]).includes(n) ? n : 7;
}

interface StatRow { day: string; game: string; players: number; rounds: number; bet: bigint; payout: bigint }

export async function minigameStats(args: { tenantId: string; days: number; tzOffsetMin: number; now?: Date }) {
  const now = args.now ?? new Date();
  const since = tzWindowStartUtc(now, args.days, args.tzOffsetMin);
  const rows = await prisma.$queryRaw<StatRow[]>`
    SELECT to_char(date_trunc('day', "createdAt" + (${args.tzOffsetMin} * INTERVAL '1 minute')), 'YYYY-MM-DD') AS day,
      game,
      COUNT(DISTINCT "userId")::int AS players,
      COUNT(*)::int AS rounds,
      COALESCE(SUM("betAmount"), 0)::bigint AS bet,
      COALESCE(SUM("payoutAmount"), 0)::bigint AS payout
    FROM "MiniGameRound"
    WHERE "tenantId" = ${args.tenantId} AND "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC'
    GROUP BY 1, 2
    ORDER BY 1 DESC, 2`;
  // 汇总的「人数」要去重整个窗口,不能把每天的人数相加。
  const totals = await prisma.$queryRaw<Array<{ game: string; players: number; rounds: number; bet: bigint; payout: bigint }>>`
    SELECT game, COUNT(DISTINCT "userId")::int AS players, COUNT(*)::int AS rounds,
      COALESCE(SUM("betAmount"), 0)::bigint AS bet, COALESCE(SUM("payoutAmount"), 0)::bigint AS payout
    FROM "MiniGameRound"
    WHERE "tenantId" = ${args.tenantId} AND "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC'
    GROUP BY game`;
  const named = <T extends { game: string; bet: bigint; payout: bigint }>(r: T) => ({
    ...r,
    gameName: minigameMeta(r.game)?.name ?? r.game,
    ggr: r.bet - r.payout,
    /** 实际返还率,万分比;没有投注时为 null。 */
    rtpBps: r.bet > 0n ? Number((r.payout * 10000n) / r.bet) : null,
  });
  return {
    days: args.days,
    since: tenantDayKey(since, args.tzOffsetMin),
    daily: rows.map(named),
    totals: totals.map(named),
  };
}

export async function listMinigameRounds(args: {
  tenantId: string;
  page: number;
  pageSize: number;
  game?: string | null;
  /** 玩家账号(精确)或注单号(16 位数字,可带分隔符)。 */
  q?: string | null;
}) {
  const where: { tenantId: string; game?: string; userId?: string; id?: string } = { tenantId: args.tenantId };
  if (args.game && isMinigameCode(args.game)) where.game = args.game;

  const q = (args.q ?? '').trim();
  if (q) {
    const digits = q.replace(/[\s-]/g, '');
    if (/^\d{16}$/.test(digits)) {
      const hit = await prisma.roundNo.findFirst({ where: { tenantId: args.tenantId, source: 'MINIGAME', no: digits }, select: { anchorKey: true } });
      if (!hit) return { total: 0, items: [] };
      where.id = hit.anchorKey;
    } else {
      const u = await prisma.user.findFirst({ where: { tenantId: args.tenantId, username: q }, select: { id: true } });
      if (!u) return { total: 0, items: [] };
      where.userId = u.id;
    }
  }

  const [total, rows] = await Promise.all([
    prisma.miniGameRound.count({ where }),
    prisma.miniGameRound.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (args.page - 1) * args.pageSize,
      take: args.pageSize,
      // 不取种子原文:后台列表没有理由看到一颗还没轮换的种子(PRD §3.6)。
      select: { id: true, userId: true, game: true, betAmount: true, payoutAmount: true, params: true, result: true, createdAt: true },
    }),
  ]);
  const ids = rows.map((r) => r.id);
  const userIds = [...new Set(rows.map((r) => r.userId))];
  const [nos, users] = await Promise.all([
    ids.length ? prisma.roundNo.findMany({ where: { tenantId: args.tenantId, source: 'MINIGAME', anchorKey: { in: ids } }, select: { no: true, anchorKey: true } }) : [],
    userIds.length ? prisma.user.findMany({ where: { tenantId: args.tenantId, id: { in: userIds } }, select: { id: true, username: true } }) : [],
  ]);
  const noOf = new Map(nos.map((n) => [n.anchorKey, n.no]));
  const nameOf = new Map(users.map((u) => [u.id, u.username]));
  return {
    total,
    items: rows.map((r) => ({
      id: r.id,
      roundNo: noOf.get(r.id) ?? null,
      createdAt: r.createdAt,
      username: nameOf.get(r.userId) ?? r.userId,
      game: r.game,
      gameName: minigameMeta(r.game)?.name ?? r.game,
      betAmount: r.betAmount,
      payoutAmount: r.payoutAmount,
      params: r.params,
      result: r.result,
    })),
  };
}
