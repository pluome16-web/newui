// 六合彩结算的本机结构测量(修前基线)。betting_test 专用。
// 战役「六合彩结算吞吐」T02,PRD `docs/prd/2026-09-17-lottery-settle-throughput.md` §3.0。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/bench-lottery-settle.ts [注数,逗号分隔,默认 1000,10000,50000]
//   残留核查:DATABASE_URL=...betting_test npx tsx scripts/bench-lottery-settle.ts --check-residue <租户id,逗号分隔>
//   证收尾:  … bench-lottery-settle.ts 1000 --fail-at-group=2(第 2 组结算完成后故意抛错,看异常出口有没有清干净)
//   (开关走命令行参数、不走环境变量:这是测量脚本的调试钮,不是部署配置,不该进 env 清单)
//
// 量什么(**只记结构,不下时间结论**):每档注数 × 两种分布(均匀 / 单人超一批且跨批都中奖),各跑
//   ① 结算 `settleDraw` 跑到完 · ② 作废 `voidDraw`(另一期同形),
//   记:能否结完 · 金额逐分 · 借贷相抵 · 查询次数(整条路径 / 结算批内每注 / 每批)· 每注投递行数(按订阅者)。
// ⚠️ 原「③ 整期冲正 `reverseSettledDraw`」维度已随该功能整体下线(2026-09-22)一并删除。
// 本机与线上的绝对耗时没有可比性(PO 定「测量 = A」):日志里的毫秒数只许用来算同一台机器上的比值。
//
// 查询计数的口径 = `dbLoadStats`(`src/lib/prisma.ts` 的 `$use` 中间件),单位是「一次 Prisma 调用」,
// 不是 SQL 语句数;事务的 BEGIN / COMMIT 不在里面,单列「事务数」。开跑前先对已知调用自检(`selfCheck`),
// 数不全就停 —— 不带着一个数不全的计数器往下量。
//
// 夹具:注单按先例 `bench-lottery-exposure` 直接 createMany 落库(不走 placeBets:5 万注逐次下注本身就是
// 另一个压测),扣款按「每名玩家一条 BET 凭证」记,所以账本是完整的(入金 → 下注 → 派彩 / 退款)。
// 注单 id 由脚本给定、零填充递增 —— 结算按 id 升序每批 300 注,**哪一注落在哪一批是确定的**,
// 「单人超一批且跨批都中奖」才能在开跑前断言成立,而不是碰运气。
// 收尾挂在「建出来」那一刻(`trackTenant`),正常与异常出口都由 `runE2E` 清。

import { prisma } from '../src/lib/prisma';
import { dbLoadSnapshot } from '../src/lib/dbLoadStats';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { ACCOUNT_CURRENCY } from '../src/lib/money';
import { lotteryDayOf, demoYearMappings, oddsSnapshotForBet, type LotteryConfigShape } from '../src/lib/lotteryConfig';
import {
  saveLotteryConfig, createDraw, publishDraw, loadLotteryConfig, closeDrawNow, enterDraw, reviewDraw,
  settleDraw, voidDraw,
} from '../src/lib/lottery';
import {
  judgeBet, NUMBER_OPTIONS, LIANGMIAN_OPTIONS, ZODIAC_RING, TOUWEI_OPTIONS, WUXING_KEYS, BANBO_OPTIONS,
  type Mappings, type DrawResult,
} from '../src/lib/lotteryRules';
import { subscribersFor } from '../src/lib/promoDispatch';
import { fanOutTargets, FAN_OUT_SAMPLES } from '../src/lib/dispatchFanOutSpec';
import { ensurePromoSubscribers } from '../src/lib/promoSubscribers';
import { runE2E, trackTenant, TENANT_SCOPED_MODELS } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

assertTestDb();

const FLAGS = process.argv.slice(2).filter((a) => a.startsWith('--fail-at-group='));
const ARGV = process.argv.slice(2).filter((a) => !FLAGS.includes(a));
const PLAYERS = 500;
const BATCH = 300; // 与 lottery.ts 的 SETTLE_BATCH 同值;脚本只用它断言夹具形状,不改产品的批大小
const DRAW: DrawResult = { normals: [3, 12, 19, 28, 35, 44], special: 7 };
const WHALE_WIN_OPTION = '07'; // 特码 07 = 本期特码,必中
const FAIL_AT = Number(FLAGS[0]?.split('=')[1] ?? 0);
const TENANT_PREFIX = 'bench-settle-';

type Dist = 'uniform' | 'whale';
const DIST_LABEL: Record<Dist, string> = { uniform: '均匀', whale: '单人超一批' };

// ── 查询计数探针 ─────────────────────────────────────────────────────────────
// 总数以 `dbLoadStats` 为准;这层只做两件它做不到的事:按路径分段(前置 / 每批 / 收尾)与按「模型.动作」分列。
// 两者在每条路径末尾对账(`opsProbe === dbStatsDelta`),对不上就说明有查询漏数或串段。
type Seg = { kind: 'pre' | 'batch' | 'tail' | 'all'; size: number; total: number; ops: Map<string, number> };
const probe = { on: false, marker: null as string | null, segs: [] as Seg[], cur: null as Seg | null, tx: 0, ops: 0 };

function newSeg(kind: Seg['kind']): Seg {
  const s: Seg = { kind, size: -1, total: 0, ops: new Map() };
  probe.segs.push(s);
  probe.cur = s;
  return s;
}

function isMarker(action: string, args: unknown): boolean {
  if (!probe.marker || action !== 'executeRaw' || !Array.isArray(args)) return false;
  return args.slice(1).some((v) => typeof v === 'string' && v.startsWith(probe.marker!));
}

prisma.$use(async (params, next) => {
  if (!probe.on) return next(params);
  probe.ops += 1;
  if (isMarker(params.action, params.args)) newSeg('batch');
  const seg = probe.cur!;
  const key = `${params.model ?? 'raw'}.${params.action}`;
  seg.total += 1;
  seg.ops.set(key, (seg.ops.get(key) ?? 0) + 1);
  const res = await next(params);
  // 每批事务的第一条业务查询就是「取这一批的 PENDING 注单」;取回 0 条 = 分批循环结束,之后都算收尾。
  if (seg.kind === 'batch' && seg.size < 0 && params.model === 'LotteryBet' && params.action === 'findMany') {
    seg.size = Array.isArray(res) ? res.length : -2;
    if (seg.size === 0) newSeg('tail');
  }
  return res;
});

// 事务数:包一层 `$transaction`(脚本内包,不改 src)。lottery.ts 调的是同一个 prisma 实例上的方法。
{
  const orig = prisma.$transaction.bind(prisma) as (...a: unknown[]) => unknown;
  (prisma as unknown as { $transaction: (...a: unknown[]) => unknown }).$transaction = (...a: unknown[]) => {
    if (probe.on) probe.tx += 1;
    return orig(...a);
  };
}

function beginPath(marker: string | null) {
  probe.on = true;
  probe.marker = marker;
  probe.segs = [];
  probe.tx = 0;
  probe.ops = 0;
  newSeg(marker ? 'pre' : 'all');
}

interface PathStats {
  ok: boolean; error: string | null; ms: number;
  ops: number; dbStatsDelta: number; tx: number;
  pre: number; tail: number;
  batches: { size: number; total: number; ops: Record<string, number> }[];
  emptyBatch: number; // 最后那个「取回 0 条就收工」的事务里的查询数
  /** 前置 + 收尾(分批循环之外)按「模型.动作」分列 —— 看出哪一段随注数涨。 */
  outsideOps: Record<string, number>;
}

async function measurePath<T>(marker: string | null, fn: () => Promise<T>): Promise<{ stats: PathStats; value: T | null }> {
  const q0 = dbLoadSnapshot().queries;
  const t0 = performance.now();
  beginPath(marker);
  let value: T | null = null; let error: string | null = null;
  try {
    value = await fn();
  } catch (e) {
    error = e instanceof Error ? e.message.split('\n').filter(Boolean).slice(-1)[0] ?? e.message : String(e);
  } finally {
    probe.on = false;
  }
  const ms = performance.now() - t0;
  const segs = probe.segs;
  const full = segs.filter((s) => s.kind === 'batch' && s.size > 0);
  const empty = segs.find((s) => s.kind === 'batch' && s.size === 0);
  const stats: PathStats = {
    ok: error === null, error, ms: Math.round(ms),
    ops: probe.ops, dbStatsDelta: dbLoadSnapshot().queries - q0, tx: probe.tx,
    pre: segs.filter((s) => s.kind === 'pre' || s.kind === 'all').reduce((a, s) => a + s.total, 0),
    tail: segs.filter((s) => s.kind === 'tail').reduce((a, s) => a + s.total, 0),
    batches: full.map((s) => ({ size: s.size, total: s.total, ops: Object.fromEntries(s.ops) })),
    emptyBatch: empty?.total ?? 0,
    outsideOps: {},
  };
  for (const sg of segs) {
    if (sg.kind === 'batch') continue;
    for (const [k, n] of sg.ops) stats.outsideOps[k] = (stats.outsideOps[k] ?? 0) + n;
  }
  return { stats, value };
}

// ── 自检:计数器必须数全四类调用(普通 / 交互式事务内 / $queryRaw / $executeRaw)──────────────────
interface CheckRow { what: string; expect: number; probe: number; dbStats: number; ok: boolean }

async function selfCheck(): Promise<CheckRow[]> {
  const rows: CheckRow[] = [];
  const run = async (what: string, expect: number, fn: () => Promise<unknown>) => {
    const { stats } = await measurePath(null, async () => { await fn(); return null; });
    if (stats.error) throw new Error(`自检「${what}」自己抛了错:${stats.error}`);
    rows.push({ what, expect, probe: stats.ops, dbStats: stats.dbStatsDelta, ok: stats.ops === expect && stats.dbStatsDelta === expect });
  };
  const N = 5; const M = 4; const K = 3;
  await run(`普通查询 ×${N}`, N, async () => { for (let i = 0; i < N; i++) await prisma.tenant.count(); });
  await run(`交互式事务内查询 ×${M}`, M, () => prisma.$transaction(async (tx) => { for (let i = 0; i < M; i++) await tx.tenant.count(); }));
  await run(`$queryRaw ×${K}`, K, async () => { for (let i = 0; i < K; i++) await prisma.$queryRaw`SELECT 1 AS x`; });
  await run(`$executeRaw ×${K}`, K, async () => { for (let i = 0; i < K; i++) await prisma.$executeRaw`SELECT 1`; });
  await run(`事务内 $queryRaw ×${K} + $executeRaw ×${K}`, 2 * K, () => prisma.$transaction(async (tx) => {
    for (let i = 0; i < K; i++) await tx.$queryRaw`SELECT 1 AS x`;
    for (let i = 0; i < K; i++) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`bench-selfcheck:${i}`}, 0))`;
  }));
  await run(`混合:普通 ${N} + 事务内 ${M} + raw ${K}+${K}`, N + M + 2 * K, async () => {
    for (let i = 0; i < N; i++) await prisma.tenant.count();
    await prisma.$transaction(async (tx) => { for (let i = 0; i < M; i++) await tx.tenant.count(); });
    for (let i = 0; i < K; i++) await prisma.$queryRaw`SELECT 1 AS x`;
    for (let i = 0; i < K; i++) await prisma.$executeRaw`SELECT 1`;
  });

  // 事务数与分段:造一段「前置 1 → 批标记(带 lottery-settle: 参数的 executeRaw)→ 取注单 0 条 → 收尾 1」
  const { stats } = await measurePath('lottery-settle:', async () => {
    await prisma.tenant.count();
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'lottery-settle:bench-selfcheck'}, 0))`;
      await tx.lotteryBet.findMany({ where: { tenantId: '__bench_selfcheck_none__' }, take: 1 });
    });
    await prisma.tenant.count();
    return null;
  });
  rows.push({ what: '分段:前置 1', expect: 1, probe: stats.pre, dbStats: -1, ok: stats.pre === 1 });
  rows.push({ what: '分段:空批(锁 + 取注单)', expect: 2, probe: stats.emptyBatch, dbStats: -1, ok: stats.emptyBatch === 2 });
  rows.push({ what: '分段:收尾 1', expect: 1, probe: stats.tail, dbStats: -1, ok: stats.tail === 1 });
  rows.push({ what: '事务数(包 $transaction)', expect: 1, probe: stats.tx, dbStats: -1, ok: stats.tx === 1 });
  rows.push({ what: '分段合计 = 总数', expect: 4, probe: stats.ops, dbStats: stats.dbStatsDelta, ok: stats.ops === 4 && stats.dbStatsDelta === 4 });
  return rows;
}

// ── 夹具 ────────────────────────────────────────────────────────────────────────
function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const pick = <T>(r: () => number, xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
const n2 = (n: number) => String(n).padStart(2, '0');

// 玩法占比与选项生成:与 bench-lottery-exposure 同一份(复制而非 import —— 那个脚本 import 即运行)。
const MIX: [string, number][] = [
  ['tema', 0.35], ['liangmian', 0.12], ['texiao', 0.08], ['touwei', 0.03], ['wuxing', 0.02], ['sebo', 0.03], ['banbo', 0.02],
  ['zhengma', 0.1], ['zhengmate', 0.05], ['lianma', 0.12], ['lianxiao', 0.05], ['lianwei', 0.03],
];

function randomOption(r: () => number, play: string): string {
  const nums = (k: number) => {
    const s = new Set<number>(); while (s.size < k) s.add(1 + Math.floor(r() * 49));
    return [...s].sort((a, b) => a - b).map(n2).join('+');
  };
  switch (play) {
    case 'tema': case 'zhengma': return pick(r, NUMBER_OPTIONS);
    case 'liangmian': return pick(r, LIANGMIAN_OPTIONS);
    case 'texiao': return pick(r, ZODIAC_RING);
    case 'touwei': return pick(r, TOUWEI_OPTIONS);
    case 'wuxing': return pick(r, WUXING_KEYS);
    case 'sebo': return pick(r, ['RED', 'BLUE', 'GREEN']);
    case 'banbo': return pick(r, BANBO_OPTIONS);
    case 'zhengmate': return `P${1 + Math.floor(r() * 6)}:${pick(r, NUMBER_OPTIONS)}`;
    case 'lianma': { const sub = pick(r, ['2ALL', '3ALL', '3OF2', 'TE2'] as const); return `${sub}:${nums(sub === '2ALL' || sub === 'TE2' ? 2 : 3)}`; }
    case 'lianxiao': {
      const k = 2 + Math.floor(r() * 2); const s = new Set<string>(); while (s.size < k) s.add(pick(r, ZODIAC_RING));
      return `LX${k}:${[...s].sort((a, b) => ZODIAC_RING.indexOf(a as never) - ZODIAC_RING.indexOf(b as never)).join('+')}`;
    }
    default: { const k = 2 + Math.floor(r() * 2); const s = new Set<number>(); while (s.size < k) s.add(Math.floor(r() * 10)); return `LW${k}:${[...s].sort((a, b) => a - b).join('+')}`; }
  }
}

interface BetRow {
  id: string; tenantId: string; userId: string; drawId: string; play: string; option: string;
  oddsMilli: number; detail: Record<string, unknown>; amountCents: bigint;
}

/**
 * 造一期 N 注。`whale` 分布:第 0 号玩家拿走 40% 的注(按 id 顺序每 5 注占 2 注,均匀铺满每一批),
 * 他的注里每 7 注有 1 注押特码 07(本期特码,必中)—— 于是每一批都有他的中奖注。
 */
function genBets(size: number, dist: Dist, drawId: string, tenantId: string, cfg: LotteryConfigShape, userIds: string[], idPrefix: string): BetRow[] {
  const r = rng(size * 7 + (dist === 'whale' ? 1 : 0));
  const cum: [string, number][] = []; let acc = 0;
  for (const [p, w] of MIX) { acc += w; cum.push([p, acc]); }
  const rows: BetRow[] = [];
  let whaleIdx = 0;
  for (let i = 0; i < size; i++) {
    const isWhale = dist === 'whale' && i % 5 < 2;
    let play: string; let option: string; let userId: string;
    if (isWhale) {
      userId = userIds[0];
      if (whaleIdx % 7 === 0) { play = 'tema'; option = WHALE_WIN_OPTION; } else {
        const x = r() * acc; play = cum.find(([, c]) => x <= c)![0]; option = randomOption(r, play);
      }
      whaleIdx += 1;
    } else {
      const x = r() * acc; play = cum.find(([, c]) => x <= c)![0]; option = randomOption(r, play);
      userId = dist === 'whale' ? userIds[1 + Math.floor(r() * (userIds.length - 1))] : userIds[Math.floor(r() * userIds.length)];
    }
    const snap = oddsSnapshotForBet(cfg, play, option);
    rows.push({
      id: `${idPrefix}-${String(i).padStart(7, '0')}`, tenantId, userId, drawId, play, option,
      oddsMilli: snap.oddsMilli, detail: snap.detail as Record<string, unknown>, amountCents: BigInt(100 + Math.floor(r() * 4900)),
    });
  }
  return rows;
}

function payoutOf(b: BetRow, m: Mappings): { outcome: string; payout: bigint } {
  const { outcome, oddsMilli } = judgeBet({ play: b.play, option: b.option, detail: b.detail, oddsMilli: b.oddsMilli }, DRAW, m);
  return { outcome, payout: outcome === 'WON' ? (b.amountCents * BigInt(oddsMilli)) / 1000n : outcome === 'DRAWN' ? b.amountCents : 0n };
}

async function insertBets(rows: BetRow[]) {
  for (let off = 0; off < rows.length; off += 5000) {
    await prisma.lotteryBet.createMany({
      data: rows.slice(off, off + 5000).map((b) => ({
        id: b.id, tenantId: b.tenantId, userId: b.userId, drawId: b.drawId, play: b.play, option: b.option,
        oddsMilli: b.oddsMilli, detail: b.detail as never, amountCents: b.amountCents,
      })),
    });
  }
}

const sumBy = (rows: BetRow[]) => {
  const m = new Map<string, bigint>();
  for (const b of rows) m.set(b.userId, (m.get(b.userId) ?? 0n) + b.amountCents);
  return m;
};

// ── 核对(探针关着的时候跑,不计入路径查询数)──────────────────────────────────────
async function ledgerCheck(tid: string) {
  const [r] = await prisma.$queryRaw<Array<{ drift: number; unbalanced: number; total: bigint }>>`
    SELECT
      (SELECT count(*) FROM "Account" a WHERE a."tenantId" = ${tid} AND a."userId" IS NOT NULL
         AND a.balance <> COALESCE((SELECT sum(p.amount) FROM "Posting" p WHERE p."accountId" = a.id), 0))::int AS drift,
      (SELECT count(*) FROM (SELECT j.id FROM "JournalEntry" j JOIN "Posting" p ON p."journalEntryId" = j.id
         WHERE j."tenantId" = ${tid} GROUP BY j.id HAVING sum(p.amount) <> 0) x)::int AS unbalanced,
      (SELECT COALESCE(sum(p.amount), 0) FROM "Posting" p JOIN "JournalEntry" j ON j.id = p."journalEntryId"
         WHERE j."tenantId" = ${tid})::bigint AS total`;
  return { drift: r.drift, unbalanced: r.unbalanced, total: r.total };
}

/** 该期某类凭证记到玩家账户上的合计(引用前缀 = 那条路径的锚前缀)。 */
async function userCreditsByRefPrefix(tid: string, prefixes: string[]): Promise<{ sum: bigint; entries: number }> {
  let sum = 0n; let entries = 0;
  for (const p of prefixes) {
    const [r] = await prisma.$queryRaw<Array<{ s: bigint; n: number }>>`
      SELECT COALESCE(sum(po.amount), 0)::bigint AS s, count(DISTINCT j.id)::int AS n
      FROM "JournalEntry" j JOIN "Posting" po ON po."journalEntryId" = j.id JOIN "Account" a ON a.id = po."accountId"
      WHERE j."tenantId" = ${tid} AND a."tenantId" = ${tid} AND a."userId" IS NOT NULL AND j.reference LIKE ${`${p}%`}`;
    sum += r.s; entries += r.n;
  }
  return { sum, entries };
}

async function dispatchRows(tid: string, drawId: string) {
  const [ev] = await prisma.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM "AnalyticsEvent" e
    WHERE e."tenantId" = ${tid} AND e.type = 'bet.settled' AND e.payload->'result'->>'drawId' = ${drawId}`;
  const bySub = await prisma.$queryRaw<Array<{ subscriber: string; n: number }>>`
    SELECT d.subscriber, count(*)::int AS n FROM "EventDispatch" d JOIN "AnalyticsEvent" e ON e.id = d."eventId"
    WHERE d."tenantId" = ${tid} AND e."tenantId" = ${tid} AND e.type = 'bet.settled'
      AND e.payload->'result'->>'drawId' = ${drawId}
    GROUP BY d.subscriber ORDER BY d.subscriber`;
  return { events: ev.n, bySub: Object.fromEntries(bySub.map((r) => [r.subscriber, r.n])) as Record<string, number> };
}

const tenantDispatchTotal = async (tid: string) =>
  (await prisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM "EventDispatch" WHERE "tenantId" = ${tid}`)[0].n;

// ── 一组 ────────────────────────────────────────────────────────────────────────
interface GroupResult {
  group: number; size: number; dist: Dist; players: number; whaleBets: number;
  settle: PathStats & { status: string; pending: number; settledReturned: number | null };
  void: PathStats & { status: string; pending: number; refundedReturned: number | null };
  money: Record<string, string | number | boolean>;
  dispatch: { events: number; bySub: Record<string, number>; perBet: number; tenantDelta: number; expectedSubs: string[] };
  checks: { what: string; ok: boolean; detail: string }[];
}

async function runGroup(group: number, size: number, dist: Dist): Promise<GroupResult> {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const tenant = await prisma.tenant.create({ data: { slug: `${TENANT_PREFIX}${size}-${dist}-${stamp}`, name: `bench settle ${size} ${dist}` } });
  trackTenant(tenant.id);
  const tid = tenant.id;
  console.log(`  登记租户 ${tid}(第 ${group} 组:${size} 注 · ${DIST_LABEL[dist]})`);
  await saveLotteryConfig(tid, { enabled: true, yearMappings: demoYearMappings() });

  await prisma.user.createMany({
    data: Array.from({ length: PLAYERS }, (_, i) => ({ tenantId: tid, username: `bench-${stamp}-${String(i).padStart(3, '0')}`, passwordHash: 'x'.repeat(60) })),
  });
  const userIds = (await prisma.user.findMany({ where: { tenantId: tid }, select: { id: true }, orderBy: { username: 'asc' } })).map((u) => u.id);

  const closeAt = new Date(Date.now() + 6 * 3_600_000);
  const base = await loadLotteryConfig(tid);
  const mkDraw = async (issue: string) => {
    const d = await createDraw(tid, { issue, drawDate: lotteryDayOf(closeAt), closeAt });
    const pub = await publishDraw(tid, d.id, 'bench-admin');
    if (pub.status !== 'OPEN') throw new Error(`夹具:期次 ${issue} 开盘后应为投注中,实为 ${pub.status}`);
    const row = await prisma.lotteryDraw.findFirstOrThrow({ where: { id: d.id, tenantId: tid } });
    return { id: d.id, cfg: { ...base, plays: row.plays as unknown as LotteryConfigShape['plays'] }, mappings: row.mappings as unknown as Mappings };
  };

  const A = await mkDraw(`BS${size}${dist[0]}`);
  const betsA = genBets(size, dist, A.id, tid, A.cfg, userIds, `bs-${stamp}-a`);
  await insertBets(betsA);
  await closeDrawNow(tid, A.id); // 让出「在售位」,下一期才能直接开盘
  const B = await mkDraw(`BV${size}${dist[0]}`);
  const betsB = genBets(size, dist, B.id, tid, B.cfg, userIds, `bs-${stamp}-b`);
  await insertBets(betsB);

  // 账本:入金(下注额 + $100)→ 两期各一条 BET 凭证(每名玩家一腿)
  const stakeA = sumBy(betsA); const stakeB = sumBy(betsB);
  const funding = new Map(userIds.map((u) => [u, (stakeA.get(u) ?? 0n) + (stakeB.get(u) ?? 0n) + 10_000n]));
  await prisma.$transaction(async (tx) => {
    const ext = await getOrCreateAccount(tx, { tenantId: tid, type: 'EXTERNAL', currency: ACCOUNT_CURRENCY });
    const house = await getOrCreateAccount(tx, { tenantId: tid, type: 'HOUSE', currency: ACCOUNT_CURRENCY });
    const accs = new Map<string, Awaited<ReturnType<typeof getOrCreateAccount>>>();
    for (const u of userIds) accs.set(u, await getOrCreateAccount(tx, { tenantId: tid, type: 'USER', currency: ACCOUNT_CURRENCY, userId: u }));
    const total = [...funding.values()].reduce((s, v) => s + v, 0n);
    await postJournal(tx, {
      tenantId: tid, type: 'DEPOSIT', reference: `bench-fund:${tid}`, idempotencyKey: `bench-fund:${tid}`,
      postings: [{ account: ext, amount: -total }, ...userIds.map((u) => ({ account: accs.get(u)!, amount: funding.get(u)! }))],
    });
    for (const [draw, stake] of [[A.id, stakeA], [B.id, stakeB]] as const) {
      const sum = [...stake.values()].reduce((s, v) => s + v, 0n);
      await postJournal(tx, {
        tenantId: tid, type: 'BET', reference: `bench-bet:${draw}`, idempotencyKey: `bench-bet:${draw}`,
        postings: [...[...stake.entries()].map(([u, v]) => ({ account: accs.get(u)!, amount: -v })), { account: house, amount: sum }],
      });
    }
  }, { timeout: 300_000, maxWait: 10_000 });
  await prisma.$executeRawUnsafe('ANALYZE "LotteryBet"');

  // 夹具前置断言:单人超一批且跨批都中奖(不成立就不是在测那个形态)
  const whaleBets = dist === 'whale' ? betsA.filter((b) => b.userId === userIds[0]).length : 0;
  if (dist === 'whale') {
    if (whaleBets <= BATCH) throw new Error(`夹具:大户只有 ${whaleBets} 注,没超过一批(${BATCH})`);
    const batches = Math.ceil(size / BATCH);
    for (let k = 0; k < batches; k++) {
      const wins = betsA.slice(k * BATCH, (k + 1) * BATCH).filter((b) => b.userId === userIds[0] && payoutOf(b, A.mappings).outcome === 'WON').length;
      if (wins === 0) throw new Error(`夹具:第 ${k + 1} 批里大户没有中奖注 —— 「跨批都有中奖」不成立`);
    }
  }
  const expectedPayout = betsA.reduce((s, b) => s + payoutOf(b, A.mappings).payout, 0n);
  const sumStakeB = betsB.reduce((s, b) => s + b.amountCents, 0n);

  const checks: GroupResult['checks'] = [];
  const check = (what: string, ok: boolean, detail: string) => { checks.push({ what, ok, detail }); if (!ok) console.log(`    ✗ ${what}:${detail}`); };

  // ① 结算:录号 → 审核到「结算中」→ settleDraw 跑到完(不走 lottery-tick,量的是结算本身)
  await enterDraw(tid, 'bench-entry', A.id, DRAW);
  for (let k = 1; k <= 10; k++) { if ((await reviewDraw(tid, `bench-reviewer-${k}`, A.id)).settling) break; }
  ensurePromoSubscribers();
  // 只数**声明收彩票逐注事件**的订阅者(T05 · D-290 ②):T03 起 `rebate-accrual` / `referral-commission`
  // 按声明不收(PRD §3.2),口径取扇出判定本身(`dispatchFanOutSpec.fanOutTargets` + 它自己的彩票逐注样例),
  // 不在这里另写一份「谁收谁不收」—— 另写一份的形态是判定改了、这里还按旧名单数,两边各说各的。
  const lotteryPerBetSample = FAN_OUT_SAMPLES.find((x) => x.lotteryPerBet);
  if (!lotteryPerBetSample) throw new Error('夹具:扇出判定的样例里没有彩票逐注那一条 —— 投递判定无从取口径');
  const expectedSubs = fanOutTargets(lotteryPerBetSample.type, lotteryPerBetSample.payload, subscribersFor('bet.settled')).map((s) => s.name).sort();
  if (expectedSubs.length === 0) throw new Error('夹具:没有任何订阅者声明收彩票逐注事件 —— 「每注一行」这条会恒真');
  const dispatch0 = await tenantDispatchTotal(tid);
  const s = await measurePath('lottery-settle:', () => settleDraw(tid, A.id));
  const drawA = await prisma.lotteryDraw.findFirstOrThrow({ where: { id: A.id, tenantId: tid } });
  const pendingA = await prisma.lotteryBet.count({ where: { tenantId: tid, drawId: A.id, status: 'PENDING' } });
  const settle = { ...s.stats, status: drawA.status, pending: pendingA, settledReturned: s.value?.settled ?? null };
  check('结算:期次已开奖', drawA.status === 'SETTLED', `状态 ${drawA.status}${s.stats.error ? `;报错 ${s.stats.error}` : ''}`);
  check('结算:待结算注单为 0', pendingA === 0, `还剩 ${pendingA}`);
  check('结算:本进程独占结完全部注单', s.value?.settled === size, `settleDraw 报 ${s.value?.settled ?? '—'},应 ${size}(少了 = 有别的进程在并发结算这一期)`);
  check('结算:探针与 dbLoadStats 对账', s.stats.ops === s.stats.dbStatsDelta, `探针 ${s.stats.ops} / dbLoadStats ${s.stats.dbStatsDelta}`);

  const betPayout = (await prisma.lotteryBet.aggregate({ where: { tenantId: tid, drawId: A.id }, _sum: { payoutCents: true } }))._sum.payoutCents ?? 0n;
  const winCredits = await userCreditsByRefPrefix(tid, [`lottery-win:${A.id}:`, `lottery-draw:${A.id}:`]);
  check('金额:逐注派彩之和 = 独立重算(judgeBet)', betPayout === expectedPayout, `注单 ${betPayout} / 重算 ${expectedPayout}`);
  check('金额:派彩分录合计 = 逐注派彩之和', winCredits.sum === betPayout, `分录 ${winCredits.sum} / 注单 ${betPayout}`);
  const l1 = await ledgerCheck(tid);
  check('账本(结算后):有主账户余额 = 分录求和', l1.drift === 0, `${l1.drift} 个账户对不上`);
  check('账本(结算后):凭证借贷相抵', l1.unbalanced === 0 && l1.total === 0n, `不相抵 ${l1.unbalanced} 条,全体合计 ${l1.total}`);

  const d = await dispatchRows(tid, A.id);
  const dispatchTotal = Object.values(d.bySub).reduce((a, v) => a + v, 0);
  const tenantDelta = (await tenantDispatchTotal(tid)) - dispatch0;
  const lotterySettledSubs = subscribersFor('lottery.settled').length;
  check('投递:逐注事件数 = 注单数', d.events === size, `${d.events} / ${size}`);
  check('投递:声明收彩票逐注的订阅者恰好每注一行(其余一行不写)', expectedSubs.every((n) => d.bySub[n] === size) && Object.keys(d.bySub).length === expectedSubs.length,
    `${JSON.stringify(d.bySub)};注册表 ${expectedSubs.join('、')}`);
  check('投递:租户投递行增量 = 逐注行 + 期次事件行(另一条原理核对)', tenantDelta === dispatchTotal + lotterySettledSubs,
    `增量 ${tenantDelta} / 逐注 ${dispatchTotal} + 期次 ${lotterySettledSubs}`);

  if (FAIL_AT === group) throw new Error(`--fail-at-group=${group}:故意在第 ${group} 组中途抛错,验证异常出口的收尾`);

  // ② 作废:另一期同形(投注中),voidDraw 跑到完
  const v = await measurePath('lottery-void:', () => voidDraw(tid, B.id, { reason: 'bench:修前基线测量' }));
  const drawB = await prisma.lotteryDraw.findFirstOrThrow({ where: { id: B.id, tenantId: tid } });
  const pendingB = await prisma.lotteryBet.count({ where: { tenantId: tid, drawId: B.id, status: 'PENDING' } });
  const voidRes = { ...v.stats, status: drawB.status, pending: pendingB, refundedReturned: v.value?.refunded ?? null };
  const refund = await userCreditsByRefPrefix(tid, [`lottery-void:${B.id}:`]);
  check('作废:期次已作废', drawB.status === 'VOIDED', `状态 ${drawB.status}${v.stats.error ? `;报错 ${v.stats.error}` : ''}`);
  check('作废:待结算注单为 0', pendingB === 0, `还剩 ${pendingB}`);
  check('作废:退款分录合计 = 本金合计', refund.sum === sumStakeB, `分录 ${refund.sum} / 本金 ${sumStakeB}`);
  check('作废:探针与 dbLoadStats 对账', v.stats.ops === v.stats.dbStatsDelta, `探针 ${v.stats.ops} / dbLoadStats ${v.stats.dbStatsDelta}`);

  // ⚠️ 原「③ 整期冲正:对已结算那一期」的测量已随该功能整体下线(2026-09-22)一并删除。
  const l2 = await ledgerCheck(tid);
  check('账本(两条路径后):有主账户余额 = 分录求和', l2.drift === 0, `${l2.drift} 个账户对不上`);
  check('账本(两条路径后):凭证借贷相抵', l2.unbalanced === 0 && l2.total === 0n, `不相抵 ${l2.unbalanced} 条,全体合计 ${l2.total}`);

  return {
    group, size, dist, players: PLAYERS, whaleBets,
    settle, void: voidRes,
    money: {
      expectedPayout: String(expectedPayout), betPayout: String(betPayout), winJournalSum: String(winCredits.sum), winJournals: winCredits.entries,
      stakeB: String(sumStakeB), refundJournalSum: String(refund.sum), refundJournals: refund.entries,
    },
    dispatch: { events: d.events, bySub: d.bySub, perBet: size > 0 ? dispatchTotal / size : 0, tenantDelta, expectedSubs },
    checks,
  };
}

// ── 输出 ────────────────────────────────────────────────────────────────────────
const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : NaN);
const f2 = (n: number) => (Number.isFinite(n) ? n.toFixed(2) : '—');

function batchShape(p: PathStats) {
  const full = p.batches.filter((b) => b.size === BATCH);
  const perBet = p.batches.map((b) => b.total / b.size);
  // 「逐注」部分:每注必发的那几类(注单状态抢占 + 事件行 + 投递行)。按每批的实数除以批大小,不预设它是 3。
  const perBetKeys = ['LotteryBet.updateMany', 'AnalyticsEvent.create', 'EventDispatch.createMany'];
  const perBetFixed = p.batches.map((b) => perBetKeys.reduce((a, k) => a + (b.ops[k] ?? 0), 0) / b.size);
  return {
    batches: p.batches.length,
    fullBatchTotalMedian: median(full.map((b) => b.total)),
    perBetMedian: median(perBet), perBetMin: Math.min(...perBet), perBetMax: Math.max(...perBet),
    perBetFixedMedian: median(perBetFixed),
    restPerBatchMedian: median(p.batches.map((b) => b.total - perBetKeys.reduce((a, k) => a + (b.ops[k] ?? 0), 0))),
  };
}

function printTables(rs: GroupResult[]) {
  const head = (cols: string[]) => `| ${cols.join(' | ')} |\n|${cols.map(() => '---').join('|')}|`;
  console.log('\n## 表 1 · 每组结构事实\n');
  console.log(head(['组', '注数', '分布', '大户注数', '结算状态 / 待结算', '作废状态 / 待结算', '金额逐分', '借贷相抵', '全部判定']));
  for (const r of rs) {
    const money = r.checks.filter((c) => c.what.startsWith('金额') || c.what.startsWith('作废:退款')).every((c) => c.ok);
    const bal = r.checks.filter((c) => c.what.startsWith('账本')).every((c) => c.ok);
    console.log(`| ${r.group} | ${r.size} | ${DIST_LABEL[r.dist]} | ${r.whaleBets || '—'} | ${r.settle.status} / ${r.settle.pending} | ${r.void.status} / ${r.void.pending} | ${money ? '✓' : '✗'} | ${bal ? '✓' : '✗'} | ${r.checks.filter((c) => c.ok).length}/${r.checks.length} |`);
  }
  console.log('\n## 表 2 · 两条路径的查询次数(Prisma 调用数;事务数另列)\n');
  console.log(head(['组', '注数', '分布', '结算 总', '结算 事务', '作废 总', '作废 事务']));
  for (const r of rs) console.log(`| ${r.group} | ${r.size} | ${DIST_LABEL[r.dist]} | ${r.settle.ops} | ${r.settle.tx} | ${r.void.ops} | ${r.void.tx} |`);
  console.log('\n## 表 3 · 结算批内(每批 = 一个事务)\n');
  console.log(head(['组', '注数', '分布', '批数(非空)', '满批每批查询(中位)', '批内每注(中位 / 最小 / 最大)', '其中逐注必发三类每注', '每批其余(按人/按玩法,中位)', '前置', '空批', '收尾']));
  for (const r of rs) {
    const b = batchShape(r.settle);
    console.log(`| ${r.group} | ${r.size} | ${DIST_LABEL[r.dist]} | ${b.batches} | ${b.fullBatchTotalMedian} | ${f2(b.perBetMedian)} / ${f2(b.perBetMin)} / ${f2(b.perBetMax)} | ${f2(b.perBetFixedMedian)} | ${b.restPerBatchMedian} | ${r.settle.pre} | ${r.settle.emptyBatch} | ${r.settle.tail} |`);
  }
  console.log('\n## 表 4 · 作废批内\n');
  console.log(head(['组', '注数', '分布', '批数(非空)', '满批每批查询(中位)', '批内每注(中位)', '前置', '空批', '收尾']));
  for (const r of rs) {
    const b = batchShape(r.void);
    console.log(`| ${r.group} | ${r.size} | ${DIST_LABEL[r.dist]} | ${b.batches} | ${b.fullBatchTotalMedian} | ${f2(b.perBetMedian)} | ${r.void.pre} | ${r.void.emptyBatch} | ${r.void.tail} |`);
  }
  console.log('\n## 表 5 · 增长比值(同分布,后一档 ÷ 前一档)\n');
  console.log(head(['分布', '档位', '注数比', '结算 总', '作废 总']));
  for (const dist of ['uniform', 'whale'] as Dist[]) {
    const xs = rs.filter((r) => r.dist === dist).sort((a, b) => a.size - b.size);
    for (let i = 1; i < xs.length; i++) {
      const a = xs[i - 1]; const b = xs[i];
      console.log(`| ${DIST_LABEL[dist]} | ${a.size}→${b.size} | ${f2(b.size / a.size)} | ${f2(b.settle.ops / a.settle.ops)} | ${f2(b.void.ops / a.void.ops)} |`);
    }
  }
  console.log('\n## 表 6 · 每注写入的投递行(该期彩票逐注事件)\n');
  const subs = [...new Set(rs.flatMap((r) => Object.keys(r.dispatch.bySub)))].sort();
  console.log(head(['组', '注数', '分布', '逐注事件', ...subs.map((s) => `${s} 行`), '每注合计', '注册表订阅者']));
  for (const r of rs) console.log(`| ${r.group} | ${r.size} | ${DIST_LABEL[r.dist]} | ${r.dispatch.events} | ${subs.map((s) => r.dispatch.bySub[s] ?? 0).join(' | ')} | ${f2(r.dispatch.perBet)} | ${r.dispatch.expectedSubs.join('、')} |`);
  console.log('\n## 表 7 · 本机耗时(毫秒,仅供同机前后比值,不可外推到线上)\n');
  console.log(head(['组', '注数', '分布', '结算', '作废']));
  for (const r of rs) console.log(`| ${r.group} | ${r.size} | ${DIST_LABEL[r.dist]} | ${r.settle.ms} | ${r.void.ms} |`);
  const top = (o: Record<string, number>, n: number) => Object.entries(o).sort((x, y) => y[1] - x[1]).slice(0, n);
  for (const [label, get] of [['结算的前置 + 收尾', (r: GroupResult) => r.settle.outsideOps]] as const) {
    console.log(`\n## 附 · ${label}按「模型.动作」分列(每组前 8 项)\n`);
    for (const r of rs) console.log(`- 第 ${r.group} 组(${r.size} · ${DIST_LABEL[r.dist]}):${top(get(r), 8).map(([k, n]) => `${k} ${n}`).join(' · ')}`);
  }
  const sample = rs.find((r) => r.settle.batches.some((b) => b.size === BATCH));
  if (sample) {
    const b = sample.settle.batches.find((x) => x.size === BATCH)!;
    console.log(`\n## 附 · 结算一个满批的查询分列(第 ${sample.group} 组第一个满批,${b.total} 次)\n`);
    console.log(head(['模型.动作', '次数']));
    for (const [k, n] of Object.entries(b.ops).sort((x, y) => y[1] - x[1])) console.log(`| ${k} | ${n} |`);
  }
}

// ── 残留核查 ───────────────────────────────────────────────────────────────────
async function checkResidue(ids: string[]) {
  console.log(`残留核查:${ids.length} 个租户 id + 前缀 ${TENANT_PREFIX}`);
  let total = 0;
  const tenants = await prisma.tenant.count({ where: { id: { in: ids } } });
  const byPrefix = await prisma.tenant.count({ where: { slug: { startsWith: TENANT_PREFIX } } });
  console.log(`  Tenant(按 id)${tenants} · Tenant(按前缀)${byPrefix}`);
  total += tenants + byPrefix;
  for (const model of TENANT_SCOPED_MODELS) {
    const delegate = (prisma as unknown as Record<string, { count: (a: unknown) => Promise<number> }>)[model.charAt(0).toLowerCase() + model.slice(1)];
    try {
      const n = await delegate.count({ where: { tenantId: { in: ids } } });
      if (n > 0) console.log(`  ${model}:${n}`);
      total += n;
    } catch {
      // 测试库落后于 schema 的表:不存在就不可能有残留
    }
  }
  console.log(`残留合计 = ${total}(扫了 ${TENANT_SCOPED_MODELS.length} 张带 tenantId 的表 + Tenant)`);
  if (total > 0) process.exitCode = 1;
}

async function main() {
  if (ARGV[0] === '--check-residue') {
    await checkResidue((ARGV[1] ?? '').split(',').map((s) => s.trim()).filter(Boolean));
    return;
  }
  const sizes = (ARGV[0] ?? '1000,10000,50000').split(',').map((s) => Number(s.trim())).filter((n) => n > 0);
  console.log(`六合彩结算结构测量:档位 ${sizes.join(' / ')} 注 × 分布(均匀 / 单人超一批);每组 ${PLAYERS} 名玩家;批大小 ${BATCH}`);
  console.log(`开奖号码 正码 ${DRAW.normals.map(n2).join(' ')} 特码 ${n2(DRAW.special)};玩法比例同 bench-lottery-exposure`);

  const sc = await selfCheck();
  console.log('\n## 计数器自检(数不全就停)\n');
  console.log('| 调用 | 期望 | 探针 | dbLoadStats | 判定 |\n|---|---|---|---|---|');
  for (const r of sc) console.log(`| ${r.what} | ${r.expect} | ${r.probe} | ${r.dbStats < 0 ? '—' : r.dbStats} | ${r.ok ? '✓' : '✗'} |`);
  if (sc.some((r) => !r.ok)) throw new Error('计数器自检不过:有一类调用数不到,停止测量');

  const results: GroupResult[] = [];
  let group = 0;
  for (const size of sizes) {
    for (const dist of ['uniform', 'whale'] as Dist[]) {
      group += 1;
      console.log(`\n▶ 第 ${group} 组:${size} 注 · ${DIST_LABEL[dist]}`);
      const r = await runGroup(group, size, dist);
      results.push(r);
      console.log(`  结算 ${r.settle.ops} 次 / ${r.settle.tx} 事务 · 作废 ${r.void.ops} / ${r.void.tx} · 判定 ${r.checks.filter((c) => c.ok).length}/${r.checks.length}`);
      console.log(`RESULT ${JSON.stringify(r, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))}`);
    }
  }
  printTables(results);
  const failed = results.flatMap((r) => r.checks.filter((c) => !c.ok).map((c) => `第 ${r.group} 组 ${c.what}:${c.detail}`));
  if (failed.length > 0) {
    console.log(`\n✗ ${failed.length} 条判定不过(原样报,不调参):\n  ${failed.join('\n  ')}`);
    process.exitCode = 1;
  } else {
    console.log(`\n✓ ${results.length} 组全部判定通过`);
  }
}

runE2E(main, '六合彩结算结构测量');
