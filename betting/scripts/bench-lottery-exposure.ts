// 盘中敞口看板规模实测(betting_test 专用)。roadmap 任务池「六合彩规模两处」② —— 先量再改。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/bench-lottery-exposure.ts [注数,逗号分隔,默认 10000,50000,100000]
//
// 量什么:一期 N 注(按玩法比例、500 名玩家、组合玩法大量不同选项)时,
//   ① 看板概览 `drawExposure` 与 ② 全部投注项第一页 `drawExposureOptions` 端到端耗时;
//   ③ 分段:读注单 / 特码族 49 号 / 正码族 / 投注项聚合 / 预警;④ 读进内存的堆增量;⑤ 响应体大小。
// 只报结构性结论(增长形状、哪一段占大头):本机与生产的绝对值没有可比性(与 bench-play 同一口径)。
// 计时前先 ANALYZE(统计信息没更新时同一条查询可差近千倍,见 test-harness 记忆),每档 3 轮取中位。
// 收尾挂在「建出来」那一刻(`trackTenant`),正常与异常出口都由 `runE2E` 清。

import { prisma } from '../src/lib/prisma';
import { toJsonSafe } from '../src/lib/api';
import { lotteryDayOf, demoYearMappings, oddsSnapshotForBet, type LotteryConfigShape } from '../src/lib/lotteryConfig';
import { saveLotteryConfig, createDraw, publishDraw, loadLotteryConfig } from '../src/lib/lottery';
import { drawExposure, drawExposureOptions } from '../src/lib/lotteryReports';
import { validLotteryBetWhere } from '../src/lib/lotteryValidBet';
import {
  aggregateOptions, exposureAlerts, normalFamily, specialFamily, type ExposureBet,
} from '../src/lib/lotteryExposureSpec';
import { NUMBER_OPTIONS, LIANGMIAN_OPTIONS, ZODIAC_RING, TOUWEI_OPTIONS, WUXING_KEYS, BANBO_OPTIONS, type Mappings } from '../src/lib/lotteryRules';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

assertTestDb();

const SIZES = (process.argv[2] ?? '10000,50000,100000').split(',').map((s) => Number(s.trim())).filter((n) => n > 0);
const PLAYERS = 500;
const ROUNDS = 3;

// 确定性随机
function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const pick = <T>(r: () => number, xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
const n2 = (n: number) => String(n).padStart(2, '0');

// 玩法占比(按注数):特码类为主,组合类选项分散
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

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
async function timed<T>(fn: () => Promise<T> | T): Promise<[T, number]> {
  const t0 = performance.now(); const v = await fn(); return [v, performance.now() - t0];
}

async function seed(size: number) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const tenant = await prisma.tenant.create({ data: { slug: `bench-exp-${size}-${stamp}`, name: `bench exposure ${size}` } });
  trackTenant(tenant.id);
  const tid = tenant.id;
  await saveLotteryConfig(tid, { enabled: true, yearMappings: demoYearMappings() });
  const closeAt = new Date(Date.now() + 6 * 3_600_000);
  const d = await createDraw(tid, { issue: `B${size}`, drawDate: lotteryDayOf(closeAt), closeAt });
  await publishDraw(tid, d.id, 'bench');
  const draw = await prisma.lotteryDraw.findFirstOrThrow({ where: { id: d.id, tenantId: tid } });
  const base = await loadLotteryConfig(tid);
  const cfg: LotteryConfigShape = { ...base, plays: draw.plays as unknown as LotteryConfigShape['plays'] };

  await prisma.user.createMany({ data: Array.from({ length: PLAYERS }, (_, i) => ({ tenantId: tid, username: `bench-${stamp}-${i}`, passwordHash: 'x'.repeat(60) })) });
  const users = await prisma.user.findMany({ where: { tenantId: tid }, select: { id: true } });

  const r = rng(size);
  const cum: [string, number][] = []; let acc = 0;
  for (const [p, w] of MIX) { acc += w; cum.push([p, acc]); }
  const openedAt = Date.now() - 3 * 3_600_000;
  const CHUNK = 5000;
  for (let off = 0; off < size; off += CHUNK) {
    const rows = [];
    for (let i = off; i < Math.min(size, off + CHUNK); i++) {
      const x = r() * acc; const play = cum.find(([, c]) => x <= c)![0];
      const option = randomOption(r, play);
      const snap = oddsSnapshotForBet(cfg, play, option);
      rows.push({
        tenantId: tid, userId: users[Math.floor(r() * users.length)].id, drawId: d.id, play, option,
        oddsMilli: snap.oddsMilli, detail: snap.detail as never, amountCents: BigInt(100 + Math.floor(r() * 4900)),
        createdAt: new Date(openedAt + Math.floor((i / size) * 3 * 3_600_000)),
      });
    }
    await prisma.lotteryBet.createMany({ data: rows });
  }
  await prisma.$executeRawUnsafe('ANALYZE "LotteryBet"');
  return { tid, drawId: d.id, mappings: draw.mappings as unknown as Mappings };
}

async function measure(size: number) {
  const { tid, drawId, mappings } = await seed(size);
  await drawExposure(tid, drawId); // 预热

  const t: Record<string, number[]> = { total: [], options: [], fetch: [], special: [], normal: [], aggregate: [], alerts: [] };
  let heapMb = 0; let bodyKb = 0; let optionCount = 0; let optionsBodyKb = 0;
  for (let k = 0; k < ROUNDS; k++) {
    const [ov, tTotal] = await timed(() => drawExposure(tid, drawId));
    t.total.push(tTotal);
    bodyKb = Buffer.byteLength(JSON.stringify(toJsonSafe(ov))) / 1024;
    const [op, tOpt] = await timed(() => drawExposureOptions(tid, drawId, { page: 1, pageSize: 20 }));
    t.options.push(tOpt); optionCount = op.total;
    optionsBodyKb = Buffer.byteLength(JSON.stringify(toJsonSafe(op))) / 1024;

    // 分段(与 drawExposure 同一份 select 与同一组纯函数)
    globalThis.gc?.();
    const h0 = process.memoryUsage().heapUsed;
    const [raw, tFetch] = await timed(() => prisma.lotteryBet.findMany({
      where: { tenantId: tid, drawId, ...validLotteryBetWhere() },
      select: { userId: true, play: true, option: true, oddsMilli: true, amountCents: true, detail: true, createdAt: true },
    }));
    heapMb = Math.max(heapMb, (process.memoryUsage().heapUsed - h0) / 1024 / 1024);
    t.fetch.push(tFetch);
    const bets: ExposureBet[] = raw.map((b) => ({ ...b, detail: (b.detail ?? {}) as Record<string, unknown> }));
    const now = new Date();
    t.special.push((await timed(() => specialFamily(bets, mappings)))[1]);
    t.normal.push((await timed(() => normalFamily(bets)))[1]);
    const [rows, tAgg] = await timed(() => aggregateOptions(bets, {}, now));
    t.aggregate.push(tAgg);
    const total = bets.reduce((s, b) => s + b.amountCents, 0n);
    t.alerts.push((await timed(() => exposureAlerts({ rows, totalStakeCents: total, drawStatus: 'OPEN', firstBetAt: bets[0]?.createdAt ?? null, now })))[1]);
  }
  const m = (k: string) => Math.round(median(t[k]));
  console.log(
    `${String(size).padStart(6)} 注 | 概览 ${m('total')}ms · 全部投注项第一页 ${m('options')}ms`
    + ` | 分段:读注单 ${m('fetch')} · 特码族 ${m('special')} · 正码族 ${m('normal')} · 聚合 ${m('aggregate')} · 预警 ${m('alerts')} (ms)`
    + ` | 读入堆增量约 ${heapMb.toFixed(0)}MB · 概览响应 ${bodyKb.toFixed(0)}KB · 分页响应 ${optionsBodyKb.toFixed(1)}KB · 不同投注项 ${optionCount}`,
  );
}

async function main() {
  console.log(`盘中敞口看板规模实测:每档 ${ROUNDS} 轮取中位,${PLAYERS} 名玩家(本机绝对值不可比生产,看增长形状与占比)`);
  for (const size of SIZES) await measure(size);
}

runE2E(main, '盘中敞口看板规模实测');
