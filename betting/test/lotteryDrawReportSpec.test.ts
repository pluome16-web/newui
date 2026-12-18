import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MOMENT_D, specialMoments, normalMoments, drawTheory, specialRank, oddsVerdict, deviationVerdict, rateView,
  drawLuckCents, isPackage, packageStatOf, quickRange, checkRange, isqrt, addMoments, ZERO_MOMENTS, payoutUnder,
  PACKAGE_MIN_NUMBERS, type StakeGroup, type Moments,
} from '../src/lib/lotteryDrawReportSpec';
import { defaultLotteryConfig } from '../src/lib/lotteryConfig';
import { DEFAULT_WUXING_HORSE, PLAYS, NUMBER_OPTIONS } from '../src/lib/lotteryRules';
import { theoreticalRtp } from '../src/lib/lotteryTheoreticalRtp';

// PRD docs/prd/2026-09-17-lottery-draw-report.md §3.3 / §3.4 / §3.1。

const M = { zodiacYear: 'HORSE', wuxing: DEFAULT_WUXING_HORSE as Record<string, number[]> };
const CFG = defaultLotteryConfig('HORSE', DEFAULT_WUXING_HORSE as Record<string, number[]>);
const oddsOf = (play: string, option: string) => (CFG.plays as Record<string, { odds: Record<string, number> }>)[play].odds[option];

/** 固定种子伪随机(mulberry32),只用来造夹具。 */
function rng(seed: number) {
  let a = seed;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── ① 矩:公式对穷举 ─────────────────────────────────────────────────────

test('① 特码族矩 = 49 个结果穷举的期望与方差(有理数精确相等)', () => {
  const r = rng(7);
  const payouts = Array.from({ length: 49 }, () => (r() < 0.3 ? BigInt(Math.floor(r() * 500000)) : 0n));
  const mo = specialMoments(payouts);
  const s = payouts.reduce((a, v) => a + v, 0n);
  const s2 = payouts.reduce((a, v) => a + v * v, 0n);
  // E = s/49,Var = s2/49 − s²/49²
  assert.equal(mo.expectedD * 49n, s * MOMENT_D);
  assert.equal(mo.varianceD * 49n * 49n, (49n * s2 - s * s) * MOMENT_D);
});

test('① 正码族矩 = 对 49×48×47 种「正一·正二·正三」有序开法逐一穷举(其余位置无注)', () => {
  const r = rng(11);
  const W = Array.from({ length: 6 }, (_, i) => Array.from({ length: 49 }, () => (i < 3 && r() < 0.4 ? BigInt(Math.floor(r() * 90000)) : 0n)));
  const mo = normalMoments(W);
  let n = 0n; let sum = 0n; let sumSq = 0n;
  for (let a = 0; a < 49; a++) for (let b = 0; b < 49; b++) {
    if (b === a) continue;
    for (let c = 0; c < 49; c++) {
      if (c === a || c === b) continue;
      const x = W[0][a] + W[1][b] + W[2][c];
      n += 1n; sum += x; sumSq += x * x;
    }
  }
  assert.equal(n, 49n * 48n * 47n, '前置断言:穷举规模不对');
  // E = sum/n;Var = sumSq/n − sum²/n²。比较 E·D 与 Var·D。
  assert.equal(mo.expectedD * n, sum * MOMENT_D, '期望与穷举不一致');
  assert.equal(mo.varianceD * n * n, (sumSq * n - sum * sum) * MOMENT_D, '方差与穷举不一致(交叉项写错会红在这里)');
});

test('① 正码族:正码一个号押在任意位置都算,与正码特同号叠加(W = P + Z)', () => {
  const g: StakeGroup[] = [{ play: 'zhengma', option: '07', oddsMilli: 8000, amountCents: 1000n }];
  const t = drawTheory(g, M);
  const mo = t.plays.find((p) => p.play === 'zhengma')!.moments!;
  // 正码 07 开在 6 个正码位之一的概率 6/49,赔 8000 → E = 1000 × 8 × 6/49
  assert.equal(mo.expectedD * 49n, 1000n * 8n * 6n * MOMENT_D);
});

// ── ② 赔率判定:默认赔率模板实算 ─────────────────────────────────────────

const theoryBpsOf = (play: string, option: string, oddsMilli = oddsOf(play, option)) => {
  const g: StakeGroup[] = [{ play, option, oddsMilli, amountCents: 100000n }];
  const mo = drawTheory(g, M).plays.find((p) => p.play === play)!.moments!;
  return { bps: rateView(100000n, mo).theoryBps!, verdict: oddsVerdict(100000n, mo) };
};

test('② 赔率判定:默认模板特码 48.995 倍 → 理论 99.98%,不标(不设 98% 这种经验阈值)', () => {
  const { bps, verdict } = theoryBpsOf('tema', '07');
  assert.equal(bps, 9998);
  assert.equal(verdict, 'ok');
});

// 下面两条的赔率**显式写出**,不取默认模板:2026-09-17 默认模板已由 f5e4f3a4 改到约 97%(正码特 47.5、五行按号码数),
// 而这里要钉的是「判定会把配亏的赔率标出来」—— 用的正是当初实算出配亏的那两组旧值。
test('② 赔率判定:正码特配 79 倍 → 理论 161%,一期就标「理论不赚钱」', () => {
  const { bps, verdict } = theoryBpsOf('zhengmate', 'P1:07', 79000);
  assert.equal(bps, 16122);
  assert.equal(verdict, 'losing');
});

test('② 赔率判定:五行火 12 个号配 4.75 倍 → 116%,标;土 8 个号 4.75 倍 → 77%,不标', () => {
  assert.deepEqual(theoryBpsOf('wuxing', 'FIRE', 4750), { bps: 11632, verdict: 'losing' });
  assert.equal(theoryBpsOf('wuxing', 'EARTH', 4750).verdict, 'ok');
});

test('② 当前默认模板里,特码类与正码类没有任何一项被标「理论不赚钱」', () => {
  for (const def of PLAYS.filter((p) => p.family !== 'combo')) {
    const options = def.kind === 'number' ? NUMBER_OPTIONS : def.code === 'zhengmate' ? ['P1:01', 'P6:49'] : def.options ?? [];
    for (const o of options) assert.equal(theoryBpsOf(def.code, o).verdict, 'ok', `${def.code} ${o}`);
  }
});

// 两份理论派彩率的实现:本报表(按实际注额加权,还要方差)与 `lotteryTheoreticalRtp`(逐选项核赔率表,含组合玩法)。
// 用途不同所以各自存在;共用的口径是「号码完全随机下的精确期望」,判定都走 judgeBet —— 这条逐项钉住两边说的是同一个数,
// 任何一边改了计数方式而另一边没跟,这里当场红。
test('② **与 lotteryTheoreticalRtp 逐项一致**:默认模板里特码类 + 正码类每个选项的理论派彩率', () => {
  const items = theoreticalRtp(CFG.plays as Parameters<typeof theoreticalRtp>[0], M)
    .filter((it) => PLAYS.find((p) => p.code === it.play)?.family !== 'combo');
  assert.ok(items.length > 49 * 3, `只取到 ${items.length} 项 —— 前置断言:对照面塌了`);
  const diff = items.filter((it) => theoryBpsOf(it.play, it.option, it.oddsMilli).bps !== it.rtpBps)
    .map((it) => `${it.play} ${it.option}:报表 ${theoryBpsOf(it.play, it.option, it.oddsMilli).bps} vs 模板核算 ${it.rtpBps}`);
  assert.deepEqual(diff.slice(0, 10), [], `${diff.length} 项对不上`);
});

test('② 赔率判定:理论恰好等于注额也标(庄家理论上不赚钱)', () => {
  const mo: Moments = { expectedD: 5000n * MOMENT_D, varianceD: 0n };
  assert.equal(oddsVerdict(5000n, mo), 'losing');
  assert.equal(oddsVerdict(5001n, mo), 'ok');
});

test('② 两面盘和局退本金计入理论派彩(49 开出时整组和局)', () => {
  const g: StakeGroup[] = [{ play: 'liangmian', option: 'BIG', oddsMilli: 2000, amountCents: 49000n }];
  const mo = drawTheory(g, M).plays[0].moments!;
  // 大 = 25..48 共 24 个号赢 2 倍,49 和局退 1 倍 → 期望 = 49000 × (24×2 + 1)/49 = 49000
  assert.equal(mo.expectedD, 49000n * MOMENT_D);
});

test('② 组合族:两个判定都「不计算」', () => {
  const t = drawTheory([{ play: 'lianma', option: '2ALL:05+17', oddsMilli: 55000, amountCents: 100n }], M);
  assert.equal(t.plays[0].moments, null);
  assert.equal(oddsVerdict(100n, null), 'na');
  assert.equal(deviationVerdict(100n, 0n, null), 'na');
  assert.deepEqual(rateView(100n, null), { theoryBps: null, lowBps: null, highBps: null });
});

// ── ③ 偏离判定:坎泰利界 ────────────────────────────────────────────────

test('③ **不误报**:单期一个人押一个特码号 $100 且中奖 → 正常波动内(3σ 口径会误报的那个标本)', () => {
  const g: StakeGroup[] = [{ play: 'tema', option: '07', oddsMilli: 48995, amountCents: 10000n }];
  const mo = drawTheory(g, M).plays[0].moments!;
  const hit = payoutUnder(g, { normals: [1, 2, 3, 4, 5, 6], special: 7 }, M);
  assert.equal(hit, 489950n);
  // 前置断言:按 3σ 判会报「偏高」—— 否则这条用例证明不了换界的必要
  const diffD = hit * MOMENT_D - mo.expectedD;
  assert.ok(diffD * diffD > 9n * mo.varianceD * MOMENT_D, '前置断言:3σ 下应当越界');
  assert.equal(deviationVerdict(10000n, hit, mo), 'normal');
});

test('③ **真能红(偏高)**:30 期、注额摊满 49 个号,每期都按 2 倍派彩 → 偏高', () => {
  let mo = ZERO_MOMENTS; let stake = 0n; let actual = 0n;
  for (let d = 0; d < 30; d++) {
    const g: StakeGroup[] = Array.from({ length: 49 }, (_, i) => ({ play: 'tema', option: String(i + 1).padStart(2, '0'), oddsMilli: 48995, amountCents: 1000n }));
    mo = addMoments(mo, drawTheory(g, M).plays[0].moments!);
    stake += 49000n;
    actual += payoutUnder(g, { normals: [1, 2, 3, 4, 5, 6], special: 9 }, M) * 2n;
  }
  assert.equal(deviationVerdict(stake, actual, mo), 'high');
});

test('③ **真能红(偏低)**:同上夹具,每期派彩为 0 → 偏低', () => {
  let mo = ZERO_MOMENTS; let stake = 0n;
  for (let d = 0; d < 30; d++) {
    const g: StakeGroup[] = Array.from({ length: 49 }, (_, i) => ({ play: 'tema', option: String(i + 1).padStart(2, '0'), oddsMilli: 48995, amountCents: 1000n }));
    mo = addMoments(mo, drawTheory(g, M).plays[0].moments!);
    stake += 49000n;
  }
  assert.equal(deviationVerdict(stake, 0n, mo), 'low');
});

test('③ 正常波动范围:单号 $100 下上限 ≈ 69.9 倍注额,下限夹到 0', () => {
  const g: StakeGroup[] = [{ play: 'tema', option: '07', oddsMilli: 48995, amountCents: 10000n }];
  const v = rateView(10000n, drawTheory(g, M).plays[0].moments!);
  assert.equal(v.lowBps, 0);
  assert.ok(v.highBps! > 690000 && v.highBps! < 700000, `上限 ${v.highBps}`);
});

test('③ isqrt 边界', () => {
  for (const v of [0n, 1n, 2n, 3n, 4n, 99n, 100n, 10n ** 30n, 10n ** 30n - 1n]) {
    const r = isqrt(v);
    assert.ok(r * r <= v && (r + 1n) * (r + 1n) > v, `isqrt(${v}) = ${r}`);
  }
  assert.equal(isqrt(-5n), 0n);
});

// ── ④ 开奖运气 / 特码名次 ────────────────────────────────────────────────

test('④ 开奖运气:开出无人投注的号 = 期望派彩;开出重仓号为负', () => {
  const g: StakeGroup[] = [{ play: 'tema', option: '07', oddsMilli: 49000, amountCents: 4900n }];
  const mo = drawTheory(g, M).plays[0].moments!;
  assert.equal(drawLuckCents(mo.expectedD, 0n), 4900n);
  assert.equal(drawLuckCents(mo.expectedD, 240100n) < 0n, true);
});

test('④ 特码名次:按赔付降序,并列按号码升序;无投注或无特码 → null', () => {
  const heat = Array.from({ length: 49 }, () => 0n);
  heat[6] = 500n; heat[2] = 500n; heat[40] = 900n;
  assert.equal(specialRank(heat, 41), 1);
  assert.equal(specialRank(heat, 3), 2);
  assert.equal(specialRank(heat, 7), 3);
  assert.equal(specialRank(heat, 1), 4);
  assert.equal(specialRank(null, 7), null);
  assert.equal(specialRank(heat, null), null);
});

test('④ drawTheory 给出的特码族 49 格与逐号判定一致', () => {
  const g: StakeGroup[] = [
    { play: 'tema', option: '12', oddsMilli: 48995, amountCents: 300n },
    { play: 'liangmian', option: 'ODD', oddsMilli: 1990, amountCents: 500n },
    { play: 'texiao', option: 'HORSE', oddsMilli: 9500, amountCents: 200n },
  ];
  const heat = drawTheory(g, M).specialHeat!;
  for (const sp of [1, 12, 25, 49]) {
    assert.equal(heat[sp - 1], payoutUnder(g, { normals: [], special: sp }, M), `特码 ${sp}`);
  }
});

// ── ⑤ 包号 ───────────────────────────────────────────────────────────────

const spread = (count: number, each = 100n) => Array.from({ length: count }, (_, i) => ({ option: String(i + 1).padStart(2, '0'), amountCents: each }));

test('⑤ 包号:均摊 40 个号是;39 个号不是', () => {
  assert.equal(PACKAGE_MIN_NUMBERS, 40);
  assert.equal(isPackage(packageStatOf(spread(40))), true);
  assert.equal(isPackage(packageStatOf(spread(39))), false);
});

test('⑤ 包号:40 个号但一个号占 11% → 不是;恰好 10% → 是', () => {
  const heavy = spread(39, 100n).concat([{ option: '40', amountCents: 483n }]); // 483 / 4383 ≈ 11.0%
  assert.equal(isPackage(packageStatOf(heavy)), false);
  const edge = spread(39, 100n).concat([{ option: '40', amountCents: 433n }]); // 433 / 4333 = 9.99%
  assert.equal(isPackage(packageStatOf(edge)), true);
  assert.equal(isPackage({ covered: 40, stakeCents: 1000n, maxOptionCents: 100n }), true, '恰好 10% 算');
});

test('⑤ 包号:同号多注合并计覆盖;认不出的选项不计', () => {
  const s = packageStatOf([{ option: '01', amountCents: 5n }, { option: '01', amountCents: 5n }, { option: 'XX', amountCents: 999n }]);
  assert.deepEqual(s, { covered: 1, stakeCents: 10n, maxOptionCents: 10n });
});

// ── ⑥ 归属日区间 ─────────────────────────────────────────────────────────

test('⑥ 快捷区间:近 30 / 90 天含今天;本月;上月跨年与闰年', () => {
  assert.deepEqual(quickRange('last30', '2026-09-17'), { from: '2026-08-19', to: '2026-09-17' });
  assert.deepEqual(quickRange('last90', '2026-09-17'), { from: '2026-06-20', to: '2026-09-17' });
  assert.deepEqual(quickRange('thisMonth', '2026-09-17'), { from: '2026-09-01', to: '2026-09-17' });
  assert.deepEqual(quickRange('lastMonth', '2026-01-05'), { from: '2025-12-01', to: '2025-12-31' });
  assert.deepEqual(quickRange('lastMonth', '2028-03-01'), { from: '2028-02-01', to: '2028-02-29' });
});

test('⑥ 自选区间校验:格式 / 先后 / 最长 366 天', () => {
  assert.equal(checkRange('2026-01-01', '2026-12-31'), null);
  assert.equal(checkRange('2028-01-01', '2028-12-31'), null, '闰年整年 366 天可以');
  assert.match(checkRange('2026-01-01', '2027-01-02')!, /366/);
  assert.match(checkRange('2026-02-30', '2026-03-01')!, /格式/);
  assert.match(checkRange('2026-03-02', '2026-03-01')!, /晚于/);
});
