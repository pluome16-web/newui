import 'server-only';
import { prisma } from './prisma';
import { validLotteryBetWhere, LOTTERY_BET_EXCLUDED } from './lotteryValidBet';
import { drawDateOrFallback, lotteryDayOf } from './lotteryConfig';
import {
  PLAYS, PLAY_FAMILY_LABEL, colorOf, zodiacOf, ZODIAC_LABEL, type Mappings, type Zodiac, type PlayFamily,
} from './lotteryRules';
import { familyOf, normalFamily, specialFamily, type ExposureBet } from './lotteryExposureSpec';
import {
  MOMENT_D, ZERO_MOMENTS, addMoments, drawTheory, specialRank, oddsVerdict, deviationVerdict, rateView, drawLuckCents,
  isPackage, shareBps, playLabelOf, quickRange, checkRange, PACKAGE_MIN_NUMBERS,
  type Moments, type StakeGroup, type QuickRange, type OddsVerdict, type DeviationVerdict,
} from './lotteryDrawReportSpec';
import { PLAYER_UNKNOWN } from './adminRoundSpec';
import { DomainError } from './domainError';

// 六合彩期次数据报表(只读,租户作用域)。PRD `docs/prd/2026-09-17-lottery-draw-report.md`。
// 计算口径全在无 IO 的 `lotteryDrawReportSpec`,这里只取数、分组、调纯层。
// 口径:① 有效注(撤单 / 作废不算);② 期次按开奖日期(`drawDateOrFallback`)归属;
// ③ 账面盈亏 = 有效投注 − 派彩,**未扣返水与推广佣金**。
const LOTTERY_CODE = 'hk6';

export class LotteryReportError extends DomainError {}

const NON_COMBO_PLAYS = PLAYS.filter((p) => p.family !== 'combo').map((p) => p.code);
const UNSETTLED = ['SCHEDULED', 'OPEN', 'CLOSED', 'ENTERED', 'SETTLING'] as const;
const LISTED = ['SETTLED', 'REVERSED', 'VOIDED'] as const;
const EXCLUDED = [...LOTTERY_BET_EXCLUDED] as string[];

// ── 区间 ─────────────────────────────────────────────────────────────────

export type RangeInput = { quick?: QuickRange; from?: string; to?: string };

/** 解析区间:快捷项优先;自选不合法抛给运营看的原因。 */
export function resolveRange(input: RangeInput, now = new Date()): { from: string; to: string } {
  if (input.quick) return quickRange(input.quick, lotteryDayOf(now));
  if (!input.from || !input.to) return quickRange('last30', lotteryDayOf(now));
  const why = checkRange(input.from, input.to);
  if (why) throw new LotteryReportError(why);
  return { from: input.from, to: input.to };
}

const DAY_MS = 86_400_000;
const drawSelect = {
  id: true, issue: true, status: true, drawDate: true, closeAt: true, drawNumbers: true, specialNumber: true,
  mappings: true, betCount: true, betCents: true, payoutCents: true,
} as const;
type DrawRow = {
  id: string; issue: string; status: string; drawDate: string | null; closeAt: Date; drawNumbers: number[];
  specialNumber: number | null; mappings: unknown; betCount: number; betCents: bigint; payoutCents: bigint;
};

/** 区间内按开奖日期归属的期次(含未结算,调用方分拣)。存量 drawDate 为空的按封盘那天(香港)算。 */
async function drawsInRange(tenantId: string, from: string, to: string): Promise<(DrawRow & { day: string })[]> {
  const rows = await prisma.lotteryDraw.findMany({
    where: {
      tenantId, lotteryCode: LOTTERY_CODE,
      status: { in: [...LISTED, ...UNSETTLED] },
      OR: [
        { drawDate: { gte: from, lte: to } },
        // 空值兜底:封盘时刻往外放一天取回来,再在内存里按 `drawDateOrFallback` 精确归日
        { drawDate: null, closeAt: { gte: new Date(Date.parse(`${from}T00:00:00Z`) - DAY_MS), lt: new Date(Date.parse(`${to}T00:00:00Z`) + 2 * DAY_MS) } },
      ],
    },
    select: drawSelect,
  }) as DrawRow[];
  return rows
    .map((d) => ({ ...d, day: drawDateOrFallback(d.drawDate, d.closeAt) }))
    .filter((d) => d.day >= from && d.day <= to);
}

const mappingsOf = (d: { mappings: unknown }) => (d.mappings ?? {}) as Mappings;

export interface BallView { n: number; color: string; zodiac: string }
const ballsOf = (nums: number[], m: Mappings): BallView[] =>
  nums.map((n) => ({ n, color: colorOf(n), zodiac: ZODIAC_LABEL[zodiacOf(n, m.zodiacYear) as Zodiac] ?? '' }));

// ── 注单聚合 ─────────────────────────────────────────────────────────────

type PlayAgg = { stakeCents: bigint; payoutCents: bigint; bets: number };

async function aggregateBets(tenantId: string, drawIds: string[]) {
  if (drawIds.length === 0) {
    return { groups: new Map<string, StakeGroup[]>(), byPlay: new Map<string, Map<string, PlayAgg>>(), players: new Map<string, number>(), packagers: [] as PackageRow[] };
  }
  const [grouped, perPlay, players, packagers] = await Promise.all([
    prisma.lotteryBet.groupBy({
      by: ['drawId', 'play', 'option', 'oddsMilli'],
      where: { tenantId, drawId: { in: drawIds }, play: { in: NON_COMBO_PLAYS }, ...validLotteryBetWhere() },
      _sum: { amountCents: true },
    }),
    prisma.lotteryBet.groupBy({
      by: ['drawId', 'play'],
      where: { tenantId, drawId: { in: drawIds }, ...validLotteryBetWhere() },
      _sum: { amountCents: true, payoutCents: true },
      _count: true,
    }),
    prisma.$queryRaw<{ drawId: string; n: number }[]>`
      SELECT "drawId", COUNT(DISTINCT "userId")::int AS n FROM "LotteryBet"
      WHERE "tenantId" = ${tenantId} AND "drawId" = ANY(${drawIds}::text[]) AND "status"::text <> ALL(${EXCLUDED}::text[])
      GROUP BY "drawId"`,
    packageRows(tenantId, drawIds),
  ]);
  const groups = new Map<string, StakeGroup[]>();
  for (const g of grouped) {
    const list = groups.get(g.drawId) ?? [];
    list.push({ play: g.play, option: g.option, oddsMilli: g.oddsMilli, amountCents: g._sum.amountCents ?? 0n });
    groups.set(g.drawId, list);
  }
  const byPlay = new Map<string, Map<string, PlayAgg>>();
  for (const r of perPlay) {
    const m = byPlay.get(r.drawId) ?? new Map<string, PlayAgg>();
    m.set(r.play, { stakeCents: r._sum.amountCents ?? 0n, payoutCents: r._sum.payoutCents ?? 0n, bets: r._count });
    byPlay.set(r.drawId, m);
  }
  return { groups, byPlay, players: new Map(players.map((p) => [p.drawId, p.n])), packagers: packagers.filter(isPackage) };
}

type PackageRow = { drawId: string; userId: string; covered: number; stakeCents: bigint; maxOptionCents: bigint; payoutCents: bigint };

/**
 * 包号候选:按 (期, 玩家) 统计特码覆盖号数 / 注额 / 单号最大注额。
 * SQL 只做必要条件预筛(覆盖号数 ≥ 下限),**是不是包号只由纯层 `isPackage` 判** —— 口径一份。
 */
async function packageRows(tenantId: string, drawIds: string[]): Promise<PackageRow[]> {
  if (drawIds.length === 0) return [];
  return prisma.$queryRaw<PackageRow[]>`
    SELECT "drawId", "userId", COUNT(*)::int AS covered, SUM(s)::bigint AS "stakeCents",
           MAX(s)::bigint AS "maxOptionCents", SUM(p)::bigint AS "payoutCents"
    FROM (
      SELECT "drawId", "userId", "option", SUM("amountCents") AS s, SUM("payoutCents") AS p FROM "LotteryBet"
      WHERE "tenantId" = ${tenantId} AND "drawId" = ANY(${drawIds}::text[]) AND "play" = 'tema' AND "status"::text <> ALL(${EXCLUDED}::text[])
      GROUP BY "drawId", "userId", "option"
    ) o
    GROUP BY "drawId", "userId"
    HAVING COUNT(*) >= ${PACKAGE_MIN_NUMBERS}`;
}

// ── 单期计算(总览每一行与单期页共用)──────────────────────────────────────

interface DrawCalc {
  theoryByPlay: Map<string, Moments | null>;
  specialHeat: bigint[] | null;
  luckCents: bigint | null;
  rank: number | null;
}

function calcDraw(d: DrawRow, groups: StakeGroup[], byPlay: Map<string, PlayAgg>): DrawCalc {
  const t = drawTheory(groups, mappingsOf(d));
  const theoryByPlay = new Map<string, Moments | null>();
  for (const p of t.plays) theoryByPlay.set(p.play, p.moments);
  for (const play of byPlay.keys()) if (!theoryByPlay.has(play)) theoryByPlay.set(play, familyOf(play) === 'combo' ? null : ZERO_MOMENTS);
  let expectedD = 0n; let actual = 0n; let any = false;
  for (const [play, agg] of byPlay) {
    const mo = theoryByPlay.get(play);
    if (!mo) continue;
    any = true; expectedD += mo.expectedD; actual += agg.payoutCents;
  }
  return {
    theoryByPlay, specialHeat: t.specialHeat,
    luckCents: any ? drawLuckCents(expectedD, actual) : null,
    rank: specialRank(t.specialHeat, d.specialNumber),
  };
}

// ── 玩法表(区间 / 单期共用)────────────────────────────────────────────────

export interface PlayRow {
  play: string; playLabel: string; family: PlayFamily; familyLabel: string;
  draws: number; bets: number; stakeCents: bigint; payoutCents: bigint; pnlCents: bigint; actualBps: number;
  theoryBps: number | null; lowBps: number | null; highBps: number | null;
  oddsVerdict: OddsVerdict; deviationVerdict: DeviationVerdict;
}

function playRows(items: { byPlay: Map<string, PlayAgg>; calc: DrawCalc }[]): PlayRow[] {
  const acc = new Map<string, { draws: number; bets: number; stake: bigint; payout: bigint; mo: Moments | null }>();
  for (const { byPlay, calc } of items) {
    for (const [play, agg] of byPlay) {
      const e = acc.get(play) ?? { draws: 0, bets: 0, stake: 0n, payout: 0n, mo: familyOf(play) === 'combo' ? null : ZERO_MOMENTS };
      e.draws += 1; e.bets += agg.bets; e.stake += agg.stakeCents; e.payout += agg.payoutCents;
      const mo = calc.theoryByPlay.get(play);
      if (e.mo && mo) e.mo = addMoments(e.mo, mo);
      acc.set(play, e);
    }
  }
  return [...acc.entries()].map(([play, e]) => {
    const family = familyOf(play);
    const rv = rateView(e.stake, e.mo);
    return {
      play, playLabel: playLabelOf(play), family, familyLabel: PLAY_FAMILY_LABEL[family],
      draws: e.draws, bets: e.bets, stakeCents: e.stake, payoutCents: e.payout, pnlCents: e.stake - e.payout,
      actualBps: shareBps(e.payout, e.stake), ...rv,
      oddsVerdict: oddsVerdict(e.stake, e.mo), deviationVerdict: deviationVerdict(e.stake, e.payout, e.mo),
    };
  }).sort((a, b) => (a.stakeCents === b.stakeCents ? (a.play < b.play ? -1 : 1) : a.stakeCents > b.stakeCents ? -1 : 1));
}

// ── 视图:总览 ───────────────────────────────────────────────────────────

async function loadRange(tenantId: string, range: RangeInput) {
  const { from, to } = resolveRange(range);
  const all = await drawsInRange(tenantId, from, to);
  const settled = all.filter((d) => d.status === 'SETTLED');
  const agg = await aggregateBets(tenantId, settled.map((d) => d.id));
  const items = settled.map((d) => {
    const byPlay = agg.byPlay.get(d.id) ?? new Map<string, PlayAgg>();
    return { d, byPlay, calc: calcDraw(d, agg.groups.get(d.id) ?? [], byPlay) };
  });
  return { from, to, all, items, agg };
}

const byDayIssueDesc = (a: { day: string; issue: string }, b: { day: string; issue: string }) =>
  (a.day === b.day ? (a.issue < b.issue ? 1 : a.issue > b.issue ? -1 : 0) : a.day < b.day ? 1 : -1);

export async function drawReportOverview(tenantId: string, range: RangeInput) {
  const { from, to, all, items, agg } = await loadRange(tenantId, range);
  const calcById = new Map(items.map((i) => [i.d.id, i.calc]));
  const pkgCount = new Map<string, number>();
  for (const p of agg.packagers) pkgCount.set(p.drawId, (pkgCount.get(p.drawId) ?? 0) + 1);

  const listed = all.filter((d) => (LISTED as readonly string[]).includes(d.status)).sort(byDayIssueDesc);
  const draws = listed.map((d) => {
    const settled = d.status === 'SETTLED';
    const calc = calcById.get(d.id);
    const m = mappingsOf(d);
    return {
      id: d.id, issue: d.issue, drawDate: d.day, status: d.status,
      normals: ballsOf(d.drawNumbers, m), special: d.specialNumber != null ? ballsOf([d.specialNumber], m)[0] : null,
      players: settled ? agg.players.get(d.id) ?? 0 : null,
      betCount: settled ? d.betCount : null,
      betCents: settled ? d.betCents : null,
      payoutCents: settled ? d.payoutCents : null,
      pnlCents: settled ? d.betCents - d.payoutCents : null,
      marginBps: settled && d.betCents > 0n ? Number(((d.betCents - d.payoutCents) * 10000n) / d.betCents) : null,
      luckCents: calc?.luckCents ?? null,
      specialRank: calc?.rank ?? null,
      packagers: settled ? pkgCount.get(d.id) ?? 0 : null,
    };
  });
  const settledRows = draws.filter((r) => r.status === 'SETTLED');
  const betCents = settledRows.reduce((s, r) => s + (r.betCents ?? 0n), 0n);
  const payoutCents = settledRows.reduce((s, r) => s + (r.payoutCents ?? 0n), 0n);
  const lucks = settledRows.filter((r) => r.luckCents != null);
  return {
    from, to,
    totals: {
      draws: settledRows.length, betCents, payoutCents, pnlCents: betCents - payoutCents,
      marginBps: betCents > 0n ? Number(((betCents - payoutCents) * 10000n) / betCents) : null,
      luckCents: lucks.length ? lucks.reduce((s, r) => s + (r.luckCents ?? 0n), 0n) : null,
    },
    notes: {
      reversed: all.filter((d) => d.status === 'REVERSED').length,
      voided: all.filter((d) => d.status === 'VOIDED').length,
      unsettled: all.filter((d) => (UNSETTLED as readonly string[]).includes(d.status)).length,
    },
    trend: [...settledRows].reverse().map((r) => ({ drawId: r.id, issue: r.issue, pnlCents: r.pnlCents ?? 0n })),
    draws,
  };
}

// ── 视图:玩法 ───────────────────────────────────────────────────────────

export async function drawReportPlays(tenantId: string, range: RangeInput) {
  const { from, to, items } = await loadRange(tenantId, range);
  return { from, to, draws: items.length, rows: playRows(items) };
}

// ── 视图:玩家(服务端分页)──────────────────────────────────────────────

export type PlayerSort = 'turnover' | 'net' | 'package';
type PlayerAggRow = { userId: string; bets: number; draws: number; stakeCents: bigint; payoutCents: bigint };

export async function drawReportPlayers(tenantId: string, range: RangeInput, q: { sort: PlayerSort; page: number; pageSize: number }) {
  const { from, to } = resolveRange(range);
  const settled = (await drawsInRange(tenantId, from, to)).filter((d) => d.status === 'SETTLED');
  const ids = settled.map((d) => d.id);
  const size = Math.max(1, Math.min(100, Math.floor(q.pageSize)));
  const page = Math.max(1, Math.floor(q.page));
  if (ids.length === 0) return { from, to, total: 0, page, pageSize: size, rows: [] };

  const [countRows, pkgRows] = await Promise.all([
    prisma.$queryRaw<{ n: number }[]>`
      SELECT COUNT(DISTINCT "userId")::int AS n FROM "LotteryBet"
      WHERE "tenantId" = ${tenantId} AND "drawId" = ANY(${ids}::text[]) AND "status"::text <> ALL(${EXCLUDED}::text[])`,
    packageRows(tenantId, ids),
  ]);
  const total = countRows[0]?.n ?? 0;
  const pkgByUser = new Map<string, number>();
  for (const p of pkgRows) if (isPackage(p)) pkgByUser.set(p.userId, (pkgByUser.get(p.userId) ?? 0) + 1);

  const start = (page - 1) * size;
  let pageIds: string[];
  if (q.sort === 'package') {
    // 包号的人排前面(期数降序,并列按玩家 id),其余按投注额接在后面。
    const pk = [...pkgByUser.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([u]) => u);
    const head = pk.slice(start, start + size);
    const need = size - head.length;
    const tail = need > 0
      ? await pagedUserIds(tenantId, ids, 'turnover', Math.max(0, start - pk.length), need, pk)
      : [];
    pageIds = [...head, ...tail];
  } else {
    pageIds = await pagedUserIds(tenantId, ids, q.sort, start, size, []);
  }
  if (pageIds.length === 0) return { from, to, total, page, pageSize: size, rows: [] };

  const [aggs, users] = await Promise.all([
    prisma.$queryRaw<PlayerAggRow[]>`
      SELECT "userId", COUNT(*)::int AS bets, COUNT(DISTINCT "drawId")::int AS draws,
             SUM("amountCents")::bigint AS "stakeCents", SUM("payoutCents")::bigint AS "payoutCents"
      FROM "LotteryBet"
      WHERE "tenantId" = ${tenantId} AND "drawId" = ANY(${ids}::text[]) AND "userId" = ANY(${pageIds}::text[]) AND "status"::text <> ALL(${EXCLUDED}::text[])
      GROUP BY "userId"`,
    prisma.user.findMany({ where: { tenantId, id: { in: pageIds } }, select: { id: true, username: true } }),
  ]);
  const aggBy = new Map(aggs.map((a) => [a.userId, a]));
  const nameBy = new Map(users.map((u) => [u.id, u.username]));
  return {
    from, to, total, page, pageSize: size,
    rows: pageIds.map((userId) => {
      const a = aggBy.get(userId);
      const stake = a?.stakeCents ?? 0n; const payout = a?.payoutCents ?? 0n;
      return {
        userId, username: nameBy.get(userId) ?? PLAYER_UNKNOWN,
        draws: a?.draws ?? 0, bets: a?.bets ?? 0, stakeCents: stake, payoutCents: payout,
        playerNetCents: payout - stake, packageDraws: pkgByUser.get(userId) ?? 0,
      };
    }),
  };
}

async function pagedUserIds(tenantId: string, ids: string[], sort: 'turnover' | 'net', offset: number, limit: number, exclude: string[]): Promise<string[]> {
  const rows = sort === 'net'
    ? await prisma.$queryRaw<{ userId: string }[]>`
        SELECT "userId" FROM "LotteryBet"
        WHERE "tenantId" = ${tenantId} AND "drawId" = ANY(${ids}::text[]) AND "status"::text <> ALL(${EXCLUDED}::text[]) AND NOT ("userId" = ANY(${exclude}::text[]))
        GROUP BY "userId" ORDER BY SUM("payoutCents") - SUM("amountCents") DESC, "userId" ASC
        OFFSET ${offset} LIMIT ${limit}`
    : await prisma.$queryRaw<{ userId: string }[]>`
        SELECT "userId" FROM "LotteryBet"
        WHERE "tenantId" = ${tenantId} AND "drawId" = ANY(${ids}::text[]) AND "status"::text <> ALL(${EXCLUDED}::text[]) AND NOT ("userId" = ANY(${exclude}::text[]))
        GROUP BY "userId" ORDER BY SUM("amountCents") DESC, "userId" ASC
        OFFSET ${offset} LIMIT ${limit}`;
  return rows.map((r) => r.userId);
}

// ── 视图:单期 ───────────────────────────────────────────────────────────

export async function findDrawByIssue(tenantId: string, issue: string) {
  const d = await prisma.lotteryDraw.findFirst({
    where: { tenantId, lotteryCode: LOTTERY_CODE, issue: issue.trim() },
    select: { id: true, issue: true },
  });
  return d;
}

const TOP_N = 10;

export async function drawReportDetail(tenantId: string, drawId: string) {
  const d = await prisma.lotteryDraw.findFirst({ where: { id: drawId, tenantId, lotteryCode: LOTTERY_CODE }, select: drawSelect }) as DrawRow | null;
  if (!d) throw new LotteryReportError('期次不存在');
  const m = mappingsOf(d);
  const head = {
    id: d.id, issue: d.issue, status: d.status, drawDate: drawDateOrFallback(d.drawDate, d.closeAt),
    normals: ballsOf(d.drawNumbers, m), special: d.specialNumber != null ? ballsOf([d.specialNumber], m)[0] : null,
  };
  if (d.status !== 'SETTLED') return { draw: head, settled: null };

  const agg = await aggregateBets(tenantId, [d.id]);
  const byPlay = agg.byPlay.get(d.id) ?? new Map<string, PlayAgg>();
  const groups = agg.groups.get(d.id) ?? [];
  const calc = calcDraw(d, groups, byPlay);

  const bets: ExposureBet[] = groups.map((g) => ({ userId: '', play: g.play, option: g.option, oddsMilli: g.oddsMilli, amountCents: g.amountCents, detail: {}, createdAt: new Date(0) }));
  const special = specialFamily(bets, m);
  const normal = normalFamily(bets);
  let normalExpectedD = 0n; let normalActual = 0n; let normalStake = 0n;
  for (const [play, a] of byPlay) {
    if (familyOf(play) !== 'normal') continue;
    normalExpectedD += calc.theoryByPlay.get(play)?.expectedD ?? 0n;
    normalActual += a.payoutCents; normalStake += a.stakeCents;
  }
  const specialStake = special.stakeCents;
  const actualSpecial = d.specialNumber != null ? special.heat[d.specialNumber - 1] : null;

  const where = { tenantId, drawId: d.id, ...validLotteryBetWhere() };
  const [topStake, topPayout, wonCounts] = await Promise.all([
    prisma.lotteryBet.groupBy({ by: ['userId'], where, _sum: { amountCents: true, payoutCents: true }, orderBy: [{ _sum: { amountCents: 'desc' } }, { userId: 'asc' }], take: TOP_N }),
    prisma.lotteryBet.groupBy({ by: ['userId'], where, _sum: { amountCents: true, payoutCents: true }, orderBy: [{ _sum: { payoutCents: 'desc' } }, { userId: 'asc' }], take: TOP_N }),
    prisma.lotteryBet.groupBy({ by: ['userId'], where: { tenantId, drawId: d.id, status: 'WON' }, _count: true }),
  ]);
  const wonBy = new Map(wonCounts.map((w) => [w.userId, w._count]));
  const uids = [...new Set([...topStake, ...topPayout].map((r) => r.userId).concat(agg.packagers.map((p) => p.userId)))];
  const users = uids.length ? await prisma.user.findMany({ where: { tenantId, id: { in: uids } }, select: { id: true, username: true } }) : [];
  const nameBy = new Map(users.map((u) => [u.id, u.username]));
  const name = (id: string) => nameBy.get(id) ?? PLAYER_UNKNOWN;

  const betCents = d.betCents; const payoutCents = d.payoutCents;
  return {
    draw: head,
    settled: {
      players: agg.players.get(d.id) ?? 0, betCount: d.betCount, betCents, payoutCents, pnlCents: betCents - payoutCents,
      marginBps: betCents > 0n ? Number(((betCents - payoutCents) * 10000n) / betCents) : null,
      luckCents: calc.luckCents,
      plays: playRows([{ byPlay, calc }]),
      special: specialStake > 0n ? {
        stakeCents: specialStake,
        heat: special.heat.map((h) => ({ n: h.special, payoutCents: h.payoutCents, netCents: h.netCents })),
        rank: calc.rank,
        actual: actualSpecial ? { n: actualSpecial.special, netCents: actualSpecial.netCents } : null,
        worst: special.worst ? { n: special.worst.special, netCents: special.worst.netCents } : null,
      } : null,
      normal: normalStake > 0n ? {
        stakeCents: normalStake, actualPayoutCents: normalActual,
        expectedPayoutCents: normalExpectedD / MOMENT_D,
        worstPayoutCents: normal.worst?.payoutCents ?? 0n,
      } : null,
      topStake: topStake.map((r) => ({ userId: r.userId, username: name(r.userId), stakeCents: r._sum.amountCents ?? 0n, playerNetCents: (r._sum.payoutCents ?? 0n) - (r._sum.amountCents ?? 0n) })),
      topPayout: topPayout.filter((r) => (r._sum.payoutCents ?? 0n) > 0n).map((r) => ({ userId: r.userId, username: name(r.userId), payoutCents: r._sum.payoutCents ?? 0n, wonBets: wonBy.get(r.userId) ?? 0 })),
      packagers: agg.packagers
        .sort((a, b) => (a.stakeCents === b.stakeCents ? (a.userId < b.userId ? -1 : 1) : a.stakeCents > b.stakeCents ? -1 : 1))
        .map((p) => ({
          userId: p.userId, username: name(p.userId), covered: p.covered, stakeCents: p.stakeCents,
          maxShareBps: shareBps(p.maxOptionCents, p.stakeCents), playerNetCents: p.payoutCents - p.stakeCents,
        })),
    },
  };
}
