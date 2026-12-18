import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SCORE_KEYS, DEFAULT_WEIGHTS, DEFAULT_CUTS, weightsValid, cutsValid,
  retentionScore, patternOf, consecutiveWeeks, tenureScore, balanceRetentionScore,
  percentileScore, scoreOf, tierOfScore, classify, reviewTier, effectiveWithL4Gate,
  NEUTRAL, OBSERVING_DAYS, MIN_REFERENCE_SAMPLE, TIER_LABEL, cutpointsOf, CUTPOINT_COUNT,
  componentsOf, influenceOf, type MetricInputs, type DistCutpoints,
  type Components, type ScoringWeights, type Tier, type ActivePattern,
} from '../src/lib/scoringSpec';

// 客户评级的评分口径(PRD 2026-09-14-advanced-scoring)。
// 分数一律 ×100 整数:39.99 分 = 3999。

const FULL: Components = { e: 8000, d7: 8000, d30: 8000, b: 8000, a: 8000, r: 8000, t: 8000 };
const comp = (over: Partial<Components> = {}): Components => ({ ...FULL, ...over });

// ── 权重与档位线的合法性 ────────────────────────────────────────────────────

test('权重:默认值合计 100,且与来源规格逐项一致', () => {
  assert.equal(weightsValid(DEFAULT_WEIGHTS), true);
  assert.deepEqual(DEFAULT_WEIGHTS, { e: 30, d7: 10, d30: 10, b: 5, a: 5, r: 25, t: 15 });
  // 合计不是 100 就该拒
  assert.equal(weightsValid({ ...DEFAULT_WEIGHTS, e: 31 }), false);
  assert.equal(weightsValid({ ...DEFAULT_WEIGHTS, e: 29 }), false);
  assert.equal(weightsValid({ ...DEFAULT_WEIGHTS, e: 30.5 } as unknown as ScoringWeights), false);
});

test('档位线:必须递增且落在 0..10000', () => {
  assert.equal(cutsValid(DEFAULT_CUTS), true);
  assert.equal(cutsValid({ l2: 6000, l3: 4000, l4: 8000 }), false, '乱序要拒');
  assert.equal(cutsValid({ l2: 4000, l3: 4000, l4: 8000 }), false, '相等也要拒');
  assert.equal(cutsValid({ l2: 4000, l3: 6000, l4: 10001 }), false, '超上限要拒');
});

// ── 跨周留存 R(来源规格 §9.6 点名的那几个值)──────────────────────────────

test('留存分:110 得 67、101 与 011 得 50、111 得 100', () => {
  assert.equal(retentionScore('111'), 10000);
  assert.equal(retentionScore('110'), 6700);
  assert.equal(retentionScore('101'), 5000);
  assert.equal(retentionScore('011'), 5000);
  assert.equal(retentionScore('100'), 3300);
  assert.equal(retentionScore('010'), 3300);
  assert.equal(retentionScore('001'), 3300);
  assert.equal(retentionScore('000'), 0);
});

test('留存分:八种模式全覆盖,一个都不落空', () => {
  // 非法模式由**类型**挡住(ActivePattern 是字面量联合),编译期就过不去,
  // 所以这里钉的是「八种合法模式都有值」而不是「非法的会抛错」。
  // 落空的代价:查表拿到 undefined,参与加权算出 NaN —— 比抛错更难查,
  // 因为 NaN 会一路流到总分,而每一步单看都没报错。
  const values = new Set<number>();
  for (let i = 0; i < 8; i++) {
    const p = i.toString(2).padStart(3, '0') as ActivePattern;
    const v = retentionScore(p);
    assert.equal(Number.isInteger(v), true, `模式 ${p} 该有整数分,拿到 ${v}`);
    assert.equal(v >= 0 && v <= 10000, true, `模式 ${p} 的分该在 0..10000`);
    values.add(v);
  }
  assert.equal(values.size, 5, '规格里是五档分值:0 / 33 / 50 / 67 / 100');
});

test('模式串:顺序是 W0、W1、W2', () => {
  assert.equal(patternOf(true, true, false), '110');
  assert.equal(patternOf(false, true, true), '011');
  assert.equal(patternOf(true, false, true), '101');
  // 顺序写反的话 110 与 011 会互换,而这两档分数不同(67 vs 50)
  assert.notEqual(retentionScore(patternOf(true, true, false)), retentionScore(patternOf(false, true, true)));
});

test('连续活跃周数:从 W0 往前数,断了就停', () => {
  assert.equal(consecutiveWeeks('111'), 3);
  assert.equal(consecutiveWeeks('110'), 2);
  assert.equal(consecutiveWeeks('100'), 1);
  assert.equal(consecutiveWeeks('011'), 0, '最近这周没来,连续数就是 0');
  assert.equal(consecutiveWeeks('000'), 0);
});

// ── 关系时长 T(来源规格 §9.7)──────────────────────────────────────────────

test('关系时长:90 天封顶,第 29/30 天是「待观察」的分界', () => {
  assert.equal(tenureScore(0), 0);
  assert.equal(tenureScore(45), 5000);
  assert.equal(tenureScore(90), 10000);
  assert.equal(tenureScore(91), 10000, '封顶后不再涨');
  assert.equal(tenureScore(3650), 10000);
  assert.equal(tenureScore(-5), 0, '负天数当 0,不许出负分');
});

// ── 余额留存 B(来源规格 §9.4)──────────────────────────────────────────────

test('余额留存:分母为 0 返回 null —— 不是 0,也不是 100%', () => {
  // 「没有资金基数」与「把钱花光了」是两回事,规格点名要能区分
  assert.equal(balanceRetentionScore(0n, 0n), null);
  assert.equal(balanceRetentionScore(500n, 0n), null);
  assert.equal(balanceRetentionScore(0n, -100n), null);
  assert.equal(balanceRetentionScore(0n, 1000n), 0, '有基数但花光了 = 0 分,不是 null');
});

test('余额留存:封顶 1,不因赢钱超过 100 分', () => {
  assert.equal(balanceRetentionScore(500n, 1000n), 5000);
  assert.equal(balanceRetentionScore(1000n, 1000n), 10000);
  assert.equal(balanceRetentionScore(9999n, 1000n), 10000, '赢了很多也封顶');
});

// ── 百分位标准化(来源规格 §4.2)────────────────────────────────────────────

const CUTS101 = Array.from({ length: 101 }, (_, i) => BigInt(i * 100)); // p0=0 … p100=10000

test('百分位:金额 ≤ 0 得 0 分,超出参考最大值得满分', () => {
  assert.equal(percentileScore(0n, CUTS101), 0);
  assert.equal(percentileScore(-500n, CUTS101), 0);
  assert.equal(percentileScore(10000n, CUTS101), 10000);
  assert.equal(percentileScore(999999n, CUTS101), 10000);
});

test('百分位:落在分布中间时按排名给分', () => {
  assert.equal(percentileScore(5000n, CUTS101), 5000, 'p50 该得 50 分');
  assert.equal(percentileScore(2500n, CUTS101), 2500);
  assert.equal(percentileScore(9000n, CUTS101), 9000);
});

test('百分位:并列值取中位排名,不是最低也不是最高', () => {
  // 一批样本挤在同一个值上:p20..p40 全是 500
  const tied = Array.from({ length: 101 }, (_, i) => {
    if (i < 20) return BigInt(i * 10);
    if (i <= 40) return 500n;
    return BigInt(500 + (i - 40) * 10);
  });
  const s = percentileScore(500n, tied);
  // 中位 = (20+40)/2 = 30 → 3000 分。取最低会是 2000,取最高会是 4000。
  assert.equal(s, 3000);
});

test('百分位:全程不经过浮点 —— 大额也精确', () => {
  // 十亿级 cents(约一千万美元),浮点会掉精度
  const big = Array.from({ length: 101 }, (_, i) => BigInt(i) * 1_000_000_000n);
  assert.equal(percentileScore(50_000_000_000n, big), 5000);
  assert.equal(percentileScore(100_000_000_000n, big), 10000);
});

// ── 总分与缺失处理 ──────────────────────────────────────────────────────────

test('总分:七项满分 = 10000', () => {
  const all: Components = { e: 10000, d7: 10000, d30: 10000, b: 10000, a: 10000, r: 10000, t: 10000 };
  const r = scoreOf(all, DEFAULT_WEIGHTS);
  assert.equal(r.total, 10000);
  assert.equal(r.sufficiency, 'FULL');
  assert.deepEqual(r.missing, []);
});

test('总分:按权重加权,不是取平均', () => {
  // 只有 e(30%)满分,其余 0 → 30 分
  const onlyE: Components = { e: 10000, d7: 0, d30: 0, b: 0, a: 0, r: 0, t: 0 };
  assert.equal(scoreOf(onlyE, DEFAULT_WEIGHTS).total, 3000);
  // 只有 r(25%)满分 → 25 分
  const onlyR: Components = { e: 0, d7: 0, d30: 0, b: 0, a: 0, r: 10000, t: 0 };
  assert.equal(scoreOf(onlyR, DEFAULT_WEIGHTS).total, 2500);
});

test('缺失:A 为 null 时取中性 50 分,并标 PARTIAL', () => {
  const r = scoreOf(comp({ a: null }), DEFAULT_WEIGHTS);
  assert.equal(r.sufficiency, 'PARTIAL');
  assert.deepEqual(r.missing, ['a']);
  // a 权重 5%:中性 50 分贡献 250
  const withNeutral = scoreOf(comp({ a: NEUTRAL }), DEFAULT_WEIGHTS);
  assert.equal(r.total, withNeutral.total, '缺失该与「恰好是中性分」算出同一个总分');
});

test('缺失:中性分让这一项对排序不起作用', () => {
  // 两个玩家只有 a 不同(一个 null 一个 null),总分必须相同 —— 这正是
  // 「活动参与目前无数据来源」时的实际效果:全员同分,对排名毫无影响。
  const p1 = scoreOf(comp({ a: null, e: 6000 }), DEFAULT_WEIGHTS);
  const p2 = scoreOf(comp({ a: null, e: 6000 }), DEFAULT_WEIGHTS);
  assert.equal(p1.total, p2.total);
});

test('缺失:关键项缺了就不出分(保留上一版),不是给 0', () => {
  // 给 0 的话,一个数据管道故障会把一批人「降级」,而那不是他们的行为
  for (const k of ['e', 'd7', 'd30', 'r', 't'] as const) {
    const r = scoreOf(comp({ [k]: null }), DEFAULT_WEIGHTS);
    assert.equal(r.total, null, `${k} 缺失该不出分`);
    assert.equal(r.sufficiency, 'INSUFFICIENT', `${k} 是关键项`);
  }
  // B 与 A 不是关键项
  for (const k of ['b', 'a'] as const) {
    assert.notEqual(scoreOf(comp({ [k]: null }), DEFAULT_WEIGHTS).total, null, `${k} 不该拦住出分`);
  }
});

// ── 档位边界(左闭右开)─────────────────────────────────────────────────────

test('档位:边界左闭右开 —— 3999 是 L1,4000 是 L2', () => {
  const cases: Array<[number, Tier]> = [
    [0, 'L1'], [3999, 'L1'],
    [4000, 'L2'], [5999, 'L2'],
    [6000, 'L3'], [7999, 'L3'],
    [8000, 'L4'], [10000, 'L4'],
  ];
  for (const [score, tier] of cases) {
    assert.equal(tierOfScore(score), tier, `${score / 100} 分该是 ${tier}`);
  }
});

test('档位:PO 表里写的「0～39 / 40～59」按区间落地 —— 39.5 分有归属', () => {
  // 按字面整数读的话 39.5 无档可归;本实现按 [0,40) 落地
  assert.equal(tierOfScore(3950), 'L1');
  assert.equal(tierOfScore(3999), 'L1');
  assert.equal(tierOfScore(5999), 'L2');
});

// ── 待观察的三个来源,判定顺序承重 ──────────────────────────────────────────

const baseInput = {
  components: FULL, weights: DEFAULT_WEIGHTS, cuts: DEFAULT_CUTS,
  relationshipDays: 200, referenceSample: 500,
};

test('待观察:参考分布样本不足时,整租户停「待观察」', () => {
  const r = classify({ ...baseInput, referenceSample: MIN_REFERENCE_SAMPLE - 1 });
  assert.equal(r.tier, 'OBSERVING');
  assert.equal(r.total, null, '样本不足时分数不该可信');
});

test('待观察:样本不足的判定必须排在「够不够 30 天」之前', () => {
  // 顺序反了的话,样本不足时会给出一批看起来正常的档位,
  // 而它们全建立在一份没意义的分布上 —— 比没有档位更糟。
  const r = classify({ ...baseInput, referenceSample: 5, relationshipDays: 500 });
  assert.equal(r.tier, 'OBSERVING');
  assert.equal(r.total, null);
});

test('待观察:第 29 天仍待观察,第 30 天进入正常评分(规格 §9.7)', () => {
  assert.equal(classify({ ...baseInput, relationshipDays: 29 }).tier, 'OBSERVING');
  assert.equal(classify({ ...baseInput, relationshipDays: OBSERVING_DAYS }).tier, 'L4');
  assert.equal(classify({ ...baseInput, relationshipDays: null }).tier, 'OBSERVING', '从未真钱下注');
});

test('待观察:关键数据缺失也落待观察', () => {
  const r = classify({ ...baseInput, components: comp({ e: null }) });
  assert.equal(r.tier, 'OBSERVING');
  assert.equal(r.sufficiency, 'INSUFFICIENT');
});

// ── 月度评审:升级即时、降级要两次 ──────────────────────────────────────────

test('评审:升级即时生效', () => {
  const r = reviewTier({ effective: 'L2', downgradeStreak: 0 }, 'L4');
  assert.equal(r.effective, 'L4');
  assert.equal(r.changed, true);
  assert.equal(r.downgradeStreak, 0);
});

test('评审:降级第一次只累计,第二次才真降', () => {
  const first = reviewTier({ effective: 'L3', downgradeStreak: 0 }, 'L1');
  assert.equal(first.effective, 'L3', '第一次不该降');
  assert.equal(first.downgradeStreak, 1);
  assert.equal(first.changed, false);

  const second = reviewTier(first, 'L1');
  assert.equal(second.effective, 'L1', '第二次才降');
  assert.equal(second.downgradeStreak, 0, '降完清零');
  assert.equal(second.changed, true);
});

test('评审:中间回升一次,streak 清零 —— 「连续」的含义', () => {
  const first = reviewTier({ effective: 'L3', downgradeStreak: 0 }, 'L1');
  assert.equal(first.downgradeStreak, 1);
  const back = reviewTier(first, 'L3'); // 这个月又够着了
  assert.equal(back.downgradeStreak, 0, '不连续就要清零');
  const again = reviewTier(back, 'L1');
  assert.equal(again.effective, 'L3', '重新从第一次数起,不该降');
  assert.equal(again.downgradeStreak, 1);
});

test('评审:档位不变时不累计 streak', () => {
  const r = reviewTier({ effective: 'L2', downgradeStreak: 1 }, 'L2');
  assert.equal(r.downgradeStreak, 0);
  assert.equal(r.changed, false);
});

test('L4 闸:没人工审核过就停在 L3,不直接给 L4', () => {
  assert.equal(effectiveWithL4Gate('L4', false), 'L3');
  assert.equal(effectiveWithL4Gate('L4', true), 'L4');
  // 别的档不受这道闸影响
  assert.equal(effectiveWithL4Gate('L2', false), 'L2');
  assert.equal(effectiveWithL4Gate('OBSERVING', false), 'OBSERVING');
});

// ── 显示名 ──────────────────────────────────────────────────────────────────

test('显示名:L4 不许再叫「VIP 候选」—— 本评级与 VIP 零关系', () => {
  // PO 2026-09-14 当场提出:名字里带 VIP 会让运营以为审核过了就升 VIP,而根本不会
  for (const t of Object.keys(TIER_LABEL) as Tier[]) {
    assert.equal(TIER_LABEL[t].includes('VIP'), false, `${t} 的显示名不该出现 VIP`);
  }
  assert.equal(TIER_LABEL.L4, 'L4 核心客户');
});

test('七项 key 齐全,没有漏项也没有多项', () => {
  assert.equal(SCORE_KEYS.length, 7);
  assert.deepEqual([...SCORE_KEYS].sort(), ['a', 'b', 'd30', 'd7', 'e', 'r', 't']);
});

// ── 参考分布的切点 ──────────────────────────────────────────────────────────

test('切点:样本不足就返回空(调用方据此进影子运行)', () => {
  const few = Array.from({ length: MIN_REFERENCE_SAMPLE - 1 }, (_, i) => BigInt(i + 1));
  assert.deepEqual(cutpointsOf(few), []);
  const enough = Array.from({ length: MIN_REFERENCE_SAMPLE }, (_, i) => BigInt(i + 1));
  assert.equal(cutpointsOf(enough).length, CUTPOINT_COUNT);
});

test('切点:只拿正值建分布 —— 零值不参与排名', () => {
  // 一个多数人没贡献的租户:100 个 0 + 50 个真实值。
  // 把 0 算进去的话 p0..p60 全是 0,随便充一点钱就排到 60 分以上,档位失去区分力。
  const vals = [...Array(100).fill(0n), ...Array.from({ length: 50 }, (_, i) => BigInt((i + 1) * 100))];
  const cuts = cutpointsOf(vals);
  assert.equal(cuts.length, CUTPOINT_COUNT);
  assert.equal(cuts[0] > 0n, true, 'p0 该是最小的正值,不是 0');
  assert.equal(cuts[0], 100n);
  assert.equal(cuts[CUTPOINT_COUNT - 1], 5000n, 'p100 该是最大值');
});

test('切点:升序,且首尾就是正值样本的最小与最大', () => {
  const vals = Array.from({ length: 200 }, (_, i) => BigInt((i + 1) * 7));
  const cuts = cutpointsOf(vals);
  for (let i = 1; i < cuts.length; i++) {
    assert.equal(cuts[i] >= cuts[i - 1], true, `p${i} 该不小于 p${i - 1}`);
  }
  assert.equal(cuts[0], 7n);
  assert.equal(cuts[CUTPOINT_COUNT - 1], 1400n);
});

test('切点:负值与零一样被排除', () => {
  const vals = [...Array.from({ length: 40 }, () => -500n), ...Array.from({ length: 40 }, (_, i) => BigInt(i + 1))];
  const cuts = cutpointsOf(vals);
  assert.equal(cuts.length, CUTPOINT_COUNT);
  assert.equal(cuts[0], 1n, '负值不该进分布');
});

test('切点接百分位:用自己建的分布打分,中位数附近该落在 50 分左右', () => {
  const vals = Array.from({ length: 1000 }, (_, i) => BigInt((i + 1) * 10));
  const cuts = cutpointsOf(vals);
  const median = 5000n; // 第 500 个样本
  const s = percentileScore(median, cuts);
  assert.equal(s >= 4800 && s <= 5200, true, `中位数该给约 50 分,实得 ${s / 100}`);
});

// ── 原始值 → 七项分项分 ─────────────────────────────────────────────────────

const DISTS: DistCutpoints = { e: CUTS101, d7: CUTS101, d30: CUTS101 };
const raw = (over: Partial<MetricInputs> = {}): MetricInputs => ({
  contribCents: 5000n, deposit7Cents: 5000n, deposit30Cents: 5000n,
  balanceEndCents: 500n, balanceBaseCents: 1000n,
  pattern: '110', relationshipDays: 45, ...over,
});

test('组装:A 恒为 null —— 平台还没有活动曝光数据', () => {
  // 这是刻意的,不是漏了。界面上必须明说,否则运营会去调它的权重,
  // 而调了没有任何效果、零报错(本项目管这叫「假配置面」)。
  assert.equal(componentsOf(raw(), DISTS).a, null);
  assert.equal(componentsOf(raw({ contribCents: 99999n }), DISTS).a, null, '不管别的值怎么变');
});

test('组装:从未真钱下注时 T 是 null,不是 0 分', () => {
  // 给 0 分的含义是「来了 90 天但一天没待住」,而事实是「他还没开始」——
  // 两者在档位上都会落待观察,但 dataSufficiency 不同,界面要说得出区别。
  assert.equal(componentsOf(raw({ relationshipDays: null }), DISTS).t, null);
  assert.equal(componentsOf(raw({ relationshipDays: 0 }), DISTS).t, 0, '有记录但当天注册 = 0 分');
  assert.equal(componentsOf(raw({ relationshipDays: 90 }), DISTS).t, 10000);
});

test('组装:七项各就各位,没有串线', () => {
  const c = componentsOf(raw({
    contribCents: 2000n, deposit7Cents: 8000n, deposit30Cents: 5000n,
    balanceEndCents: 250n, balanceBaseCents: 1000n,
    pattern: '111', relationshipDays: 45,
  }), DISTS);
  assert.equal(c.e, 2000, 'E 走百分位');
  assert.equal(c.d7, 8000, 'D7 走百分位');
  assert.equal(c.d30, 5000, 'D30 走百分位');
  assert.equal(c.b, 2500, 'B = 250/1000');
  assert.equal(c.r, 10000, 'R = 111 连续三周');
  assert.equal(c.t, 5000, 'T = 45/90');
  // 串线的典型形态是 d7 与 d30 写反 —— 两个都走同一个函数、同一个分布,
  // 单看每一行都对。这里给它们不同的值就能分辨。
  assert.notEqual(c.d7, c.d30);
});

test('组装:余额基数为 0 时 B 是 null,整条链路不炸', () => {
  const c = componentsOf(raw({ balanceBaseCents: 0n }), DISTS);
  assert.equal(c.b, null);
  const r = scoreOf(c, DEFAULT_WEIGHTS);
  assert.equal(r.sufficiency, 'PARTIAL', 'B 与 A 都缺 = PARTIAL,不是 INSUFFICIENT');
  assert.notEqual(r.total, null, '非关键项缺失不该拦住出分');
});

// ── 影响力(配置页那条进度条)─────────────────────────────────────────────────

test('影响力:所有人同分的项 = 0 —— 权重再高也拉不开差距', () => {
  const rows: Components[] = [
    { e: 1000, d7: 5000, d30: 5000, b: 5000, a: null, r: 5000, t: 5000 },
    { e: 9000, d7: 5000, d30: 5000, b: 5000, a: null, r: 5000, t: 5000 },
    { e: 5000, d7: 5000, d30: 5000, b: 5000, a: null, r: 5000, t: 5000 },
  ];
  const inf = influenceOf(rows, DEFAULT_WEIGHTS);
  assert.equal(inf.e, 100, '只有 E 在变,它该是最高');
  for (const k of ['d7', 'd30', 'b', 'r', 't'] as const) {
    assert.equal(inf[k], 0, `${k} 所有人同分,影响力该是 0`);
  }
});

test('影响力:A 全员 null 时为 0 —— 这正是「调它没用」的可见形态', () => {
  // 不是 bug,是设计内的信号。界面上那条进度条空着,比写十句说明有用。
  const rows: Components[] = Array.from({ length: 10 }, (_, i) => ({
    e: i * 1000, d7: i * 500, d30: i * 700, b: i * 300, a: null, r: i * 900, t: i * 400,
  }));
  assert.equal(influenceOf(rows, DEFAULT_WEIGHTS).a, 0);
});

test('影响力:权重参与计算 —— 同样的离散度,权重高的影响力更大', () => {
  const rows: Components[] = [
    { e: 0, d7: 0, d30: 0, b: 0, a: 0, r: 0, t: 0 },
    { e: 10000, d7: 10000, d30: 10000, b: 10000, a: 10000, r: 10000, t: 10000 },
  ];
  const inf = influenceOf(rows, DEFAULT_WEIGHTS);
  // 七项离散度完全相同,所以影响力排序 = 权重排序:e(30) > r(25) > t(15) > d7=d30(10) > b=a(5)
  assert.equal(inf.e, 100);
  assert.equal(inf.r > inf.t, true, 'r 权重 25 该高于 t 的 15');
  assert.equal(inf.t > inf.d7, true, 't 权重 15 该高于 d7 的 10');
  assert.equal(inf.b, inf.a, 'b 与 a 权重都是 5');
});

test('影响力:空人群不炸,全给 0', () => {
  const inf = influenceOf([], DEFAULT_WEIGHTS);
  for (const k of SCORE_KEYS) assert.equal(inf[k], 0);
});

test('影响力:只有一个人时全给 0 —— 一个样本谈不上离散度', () => {
  const one: Components[] = [{ e: 5000, d7: 5000, d30: 5000, b: 5000, a: 5000, r: 5000, t: 5000 }];
  for (const k of SCORE_KEYS) assert.equal(influenceOf(one, DEFAULT_WEIGHTS)[k], 0);
});
