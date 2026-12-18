// 六合彩理论派彩率 · 计数正确性。
//
// 两件事:
//  ⓪ 系统默认模板(新租户开箱值)每一项理论派彩率 < 100%,跨两个生肖年各算一遍。
//     **只管默认模板,不管运营配的值** —— 赔率是运营的事,系统不对租户配置设闸(PO 2026-09-17 定)。
// 以及「算法算得对」:
//  ① 精确计数的结构性质(概率归一、容斥边界、已知闭式);
//  ② 与结算判定 `judgeBet` 交叉核对 —— 用**另一种原理**(随机抽开奖、逐注调结算函数数中奖)
//     复算正码 / 正码特 / 连码 / 连肖 / 连尾的中奖概率,误差须在 5σ 内。
//     计数公式与判定口径若有一边写错(比如正码特误把特码算进去、连肖只看正码),这里会红。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  perm, TOTAL_OUTCOMES, rtpBps, oddsForTargetRtp, specialOnlyCount, zhengmaCount, zhengmateCount,
  lianmaCounts, allGroupsHitCount, theoreticalRtp, type RtpCount,
} from '../src/lib/lotteryTheoreticalRtp';
import { defaultLotteryConfig } from '../src/lib/lotteryConfig';
import { judgeBet, numbersOfZodiac, DEFAULT_WUXING_HORSE, type Mappings, type DrawResult } from '../src/lib/lotteryRules';

const M: Mappings = { zodiacYear: 'HORSE', wuxing: DEFAULT_WUXING_HORSE };

// ── ⓪ 默认模板 ─────────────────────────────────────────────────────────────
// 五行按马年默认表算(默认模板就是照它定价的);别的年份号码数变了由运营改,不在本守卫范围。
for (const year of ['HORSE', 'GOAT']) {
  test(`默认模板(${year}年):每个投注项理论派彩率 < 100%(逐玩法各自断言)`, () => {
    const cfg = defaultLotteryConfig(year);
    const items = theoreticalRtp(cfg.plays, { zodiacYear: year, wuxing: DEFAULT_WUXING_HORSE });
    const plays = new Set(items.map((i) => i.play));
    assert.ok(plays.size >= 12, `只算到 ${plays.size} 个玩法,扫描面塌了`);
    for (const play of plays) {
      const over = items.filter((i) => i.play === play && i.rtpBps >= 10000);
      assert.equal(over.length, 0, `${play} 有 ${over.length} 项 ≥100%,如 ${over.slice(0, 3).map((i) => `${i.option}=${i.rtpBps / 100}%`).join('、')}`);
    }
  });
}

// ── ① 结构性质 ───────────────────────────────────────────────────────────
test('样本空间 = P(49,7);特码玩法按特码逐个计数,49 个号码的特码中奖数之和 = 全空间', () => {
  assert.equal(TOTAL_OUTCOMES, 49n * 48n * 47n * 46n * 45n * 44n * 43n);
  let sum = 0n;
  for (let n = 1; n <= 49; n++) sum += specialOnlyCount('tema', String(n).padStart(2, '0'), M).winWays;
  assert.equal(sum, TOTAL_OUTCOMES);
});

test('五行按当年表计数:火 12 个号的中奖数恰是土 8 个号的 1.5 倍;五组之和 = 全空间', () => {
  const fire = specialOnlyCount('wuxing', 'FIRE', M).winWays;
  const earth = specialOnlyCount('wuxing', 'EARTH', M).winWays;
  assert.equal(fire * 2n, earth * 3n);
  const all = (['GOLD', 'WOOD', 'WATER', 'FIRE', 'EARTH'] as const).reduce((s, k) => s + specialOnlyCount('wuxing', k, M).winWays, 0n);
  assert.equal(all, TOTAL_OUTCOMES);
  // 换一张表,结果跟着变(不许写死马年表)
  const other: Mappings = { zodiacYear: 'HORSE', wuxing: { ...DEFAULT_WUXING_HORSE, FIRE: [1, 2] } };
  assert.equal(specialOnlyCount('wuxing', 'FIRE', other).winWays * 6n, fire);
});

test('两面遇 49 和局:和局数 = 1 个特码的结果数,派彩率把和局按退本金计入', () => {
  const c = specialOnlyCount('liangmian', 'BIG', M);
  assert.equal(c.drawnWays, perm(48, 6));
  assert.equal(c.winWays, 24n * perm(48, 6));
  assert.equal(rtpBps(1990, c), Math.floor(((1.99 * 24 + 1) / 49) * 10000));
});

test('正码 = 6/49,正码特 = 1/49(闭式)', () => {
  assert.equal(zhengmaCount().winWays * 49n, TOTAL_OUTCOMES * 6n);
  assert.equal(zhengmateCount().winWays * 49n, TOTAL_OUTCOMES);
});

test('容斥边界:空组合 = 全空间;一组 4 个号「至少开出一个」= 全空间 − 7 个号全避开', () => {
  assert.equal(allGroupsHitCount([]), TOTAL_OUTCOMES);
  assert.equal(allGroupsHitCount([4]), TOTAL_OUTCOMES - perm(45, 7));
  // 组合越大越难中
  assert.ok(allGroupsHitCount([5, 5]) < allGroupsHitCount([5]));
});

test('按目标派彩率反推赔率:向下取整到 0.01 倍,且反推值的派彩率不超过目标', () => {
  const c = zhengmateCount();
  const o = oddsForTargetRtp(c.winWays, 9700);
  assert.equal(o % 10, 0);
  assert.ok(rtpBps(o, c) <= 9700);
  assert.ok(rtpBps(o + 10, c) >= 9700 - 1);
});

test('theoreticalRtp 逐项覆盖:连肖 5 档共 C(12,1..5) 个组合、连尾 C(10,1..5) 个组合、正码特 294 项', () => {
  const plays = {
    lianxiao: { odds: Object.fromEntries([1, 2, 3, 4, 5].flatMap((n) => ['RAT', 'OX', 'TIGER', 'RABBIT', 'DRAGON', 'SNAKE', 'HORSE', 'GOAT', 'MONKEY', 'ROOSTER', 'DOG', 'PIG'].map((z) => [`LX${n}:${z}`, 2000]))) },
    lianwei: { odds: Object.fromEntries([1, 2, 3, 4, 5].flatMap((n) => [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => [`LW${n}:${d}`, 2000]))) },
    zhengmate: { odds: Object.fromEntries([1, 2, 3, 4, 5, 6].flatMap((p) => Array.from({ length: 49 }, (_, i) => [`P${p}:${String(i + 1).padStart(2, '0')}`, 40000]))) },
  };
  const items = theoreticalRtp(plays, M);
  assert.equal(items.filter((i) => i.play === 'lianxiao').length, 12 + 66 + 220 + 495 + 792);
  assert.equal(items.filter((i) => i.play === 'lianwei').length, 10 + 45 + 120 + 210 + 252);
  assert.equal(items.filter((i) => i.play === 'zhengmate').length, 294);
});

// ── ② 与结算判定交叉核对(抽样)──────────────────────────────────────────
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function randomDraw(r: () => number): DrawResult {
  const pool = Array.from({ length: 49 }, (_, i) => i + 1);
  for (let i = 0; i < 7; i++) { const j = i + Math.floor(r() * (49 - i)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  return { normals: pool.slice(0, 6), special: pool[6] };
}

const TRIALS = 200_000;
const horseNums = numbersOfZodiac('HORSE', 'HORSE').length; // 5(含 49)
const ratNums = numbersOfZodiac('RAT', 'HORSE').length; // 4
const CASES: { name: string; play: string; option: string; detail?: Record<string, unknown>; count: RtpCount; tier?: 'odds2' | 'odds3' }[] = [
  { name: '正码 07', play: 'zhengma', option: '07', count: zhengmaCount() },
  { name: '正码特 P3:07', play: 'zhengmate', option: 'P3:07', count: zhengmateCount() },
  { name: '二全中', play: 'lianma', option: '2ALL:05+17', count: lianmaCounts['2ALL']() },
  { name: '三全中', play: 'lianma', option: '3ALL:05+17+33', count: lianmaCounts['3ALL']() },
  { name: '特串', play: 'lianma', option: 'TE2:05+17', count: lianmaCounts.TE2() },
  { name: '三中二·中二', play: 'lianma', option: '3OF2:05+17+33', detail: { odds2: 2, odds3: 3 }, count: lianmaCounts['3OF2_2'](), tier: 'odds2' },
  { name: '一肖 鼠', play: 'lianxiao', option: 'LX1:RAT', count: { winWays: allGroupsHitCount([ratNums]), drawnWays: 0n } },
  { name: '二连肖 鼠马', play: 'lianxiao', option: 'LX2:RAT+HORSE', count: { winWays: allGroupsHitCount([ratNums, horseNums]), drawnWays: 0n } },
  { name: '一尾 0', play: 'lianwei', option: 'LW1:0', count: { winWays: allGroupsHitCount([4]), drawnWays: 0n } },
  { name: '三连尾 0+1+9', play: 'lianwei', option: 'LW3:0+1+9', count: { winWays: allGroupsHitCount([4, 5, 5]), drawnWays: 0n } },
];

test('抽样交叉核对:结算函数数出来的中奖率与精确计数的概率相差不超过 5σ(逐注各自断言)', () => {
  const r = rng(20260917);
  const hits = CASES.map(() => 0);
  for (let t = 0; t < TRIALS; t++) {
    const d = randomDraw(r);
    CASES.forEach((c, i) => {
      const res = judgeBet({ play: c.play, option: c.option, detail: c.detail, oddsMilli: 1 }, d, M);
      if (res.outcome !== 'WON') return;
      if (c.tier === 'odds2' && res.oddsMilli !== 2) return; // 只数「恰中二」那一档
      hits[i]++;
    });
  }
  CASES.forEach((c, i) => {
    const p = Number(c.count.winWays) / Number(TOTAL_OUTCOMES);
    const sigma = Math.sqrt((p * (1 - p)) / TRIALS);
    const got = hits[i] / TRIALS;
    assert.ok(Math.abs(got - p) <= 5 * sigma + 1e-9, `${c.name}:计数概率 ${p.toFixed(5)},抽样 ${got.toFixed(5)}(σ=${sigma.toFixed(5)})`);
  });
});
