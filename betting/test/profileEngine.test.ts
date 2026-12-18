import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  evalCurve, scoreDimension, scoreValueAxis, safetyAxisOf, valueBandOf, lifecycleOf,
  DIMENSION_DICT, LIFECYCLE_DICT, VALUE_BAND_DICT, type UserCtx, type MetricLookup,
} from '../src/lib/profileEngine';
import { DEFAULT_PROFILE_CONFIG, ProfileConfigSchema, profileConfigOf, type ProfileConfig } from '../src/lib/profileConfig';
import type { MetricKey, MetricValue, MetricWindow } from '../src/lib/profileMetricDefs';

// 用户画像求值引擎(PRD 2026-07-29 §3.2/3.3 + 设计页契约三)。
// 钉的是口径不变量:曲线边界、归一、无数据态、「—」规则、生命周期优先级、配置 fail-closed。

const CTX: UserCtx = {
  tenureDays: 100, everDeposited: true, everBet: true, daysSinceLastBet: 1,
  activeDaysRecent: 5, activeDaysPrev: 5, activeDays30: 10,
};

function lookupOf(values: Partial<Record<string, MetricValue>>): MetricLookup {
  return (m: MetricKey, w: MetricWindow) => values[`${m}:${w}`];
}

// ── 曲线 ─────────────────────────────────────────────────────────────────────

test('linearCap 金额:bigint 通道,封顶与负值', () => {
  const c = { kind: 'linearCap', cap: '200000' } as const;
  assert.equal(evalCurve(c, 200000n), 10000);
  assert.equal(evalCurve(c, 400000n), 10000); // 超线封顶
  assert.equal(evalCurve(c, 100000n), 5000);
  assert.equal(evalCurve(c, 0n), 0);
  assert.equal(evalCurve(c, -50000n), 0); // 玩家净赢的 GGR → 0 分不扣分
});

test('linearCap 冷启动折算:生效上限 = min(满分线, 注册天数)', () => {
  const c = { kind: 'linearCap', cap: 20 } as const;
  // 注册 3 天、活跃 3 天:未折算 = 1500(压分);折算后 = 满分。
  assert.equal(evalCurve(c, 3, { tenureAdjusted: true, tenureDays: 3 }), 10000);
  assert.equal(evalCurve(c, 3), 1500);
  // 老用户不受影响。
  assert.equal(evalCurve(c, 10, { tenureAdjusted: true, tenureDays: 100 }), 5000);
});

test('linearDown 反向线性:full/zero 边界与中段', () => {
  const c = { kind: 'linearDown', full: 2000, zero: 9000 } as const;
  assert.equal(evalCurve(c, 2000), 10000);
  assert.equal(evalCurve(c, 1000), 10000);
  assert.equal(evalCurve(c, 9000), 0);
  assert.equal(evalCurve(c, 9500), 0);
  assert.equal(evalCurve(c, 5500), 5000);
  // 提现笔数档:0 笔满分,6 笔零分。
  const cnt = { kind: 'linearDown', full: 0, zero: 6 } as const;
  assert.equal(evalCurve(cnt, 0), 10000);
  assert.equal(evalCurve(cnt, 6), 0);
  assert.equal(evalCurve(cnt, 3), 5000);
});

test('buckets:命中取档,未命中为 0', () => {
  const c = { kind: 'buckets' as const, buckets: [{ lte: 3, pct: 100 }, { lte: 7, pct: 60 }, { lte: 14, pct: 30 }] };
  assert.equal(evalCurve(c, 0), 10000);
  assert.equal(evalCurve(c, 3), 10000);
  assert.equal(evalCurve(c, 7), 6000);
  assert.equal(evalCurve(c, 14), 3000);
  assert.equal(evalCurve(c, 15), 0);
});

// ── 归一与无数据态 ────────────────────────────────────────────────────────────

test('scoreDimension:noData 因子退出归一,分数仍满量程', () => {
  // 价值轴五因子:recencyDays 无数据(从未下注但充过值的极端),其余全满 → 应仍为 100,而不是 90。
  const r = scoreDimension('value', DEFAULT_PROFILE_CONFIG, lookupOf({
    'netDeposit:lifetime': { v: 200000n }, 'ggr:lifetime': { v: 50000n },
    'turnover:d30': { v: 500000n }, 'activeDays:d30': { v: 20 },
    'recencyDays:lifetime': { noData: true },
  }), CTX);
  assert.equal(r.state, 'ok');
  assert.equal(r.score, 100);
  assert.equal(r.factors.find((f) => f.metric === 'recencyDays')?.noData, true);
});

test('scoreDimension:全因子 noData → 轴 noData;任一 insufficient → 轴数据不足', () => {
  const noData = scoreDimension('bonusHealth', DEFAULT_PROFILE_CONFIG, lookupOf({
    'bonusCompletion:lifetime': { noData: true }, 'bonusRedeposit:lifetime': { noData: true }, 'bonusDependency:lifetime': { noData: true },
  }), CTX);
  assert.equal(noData.state, 'noData');
  assert.equal(noData.score, null);

  const insufficient = scoreDimension('bonusHealth', DEFAULT_PROFILE_CONFIG, lookupOf({
    'bonusCompletion:lifetime': { insufficient: true }, 'bonusRedeposit:lifetime': { v: 5000 }, 'bonusDependency:lifetime': { v: 1000 },
  }), CTX);
  assert.equal(insufficient.state, 'insufficient');
  assert.equal(insufficient.score, null);
});

test('加权归一:默认价值轴半程输入的期望分', () => {
  // 净存款 $1000/2000=50%×30 + GGR $250/500=50%×25 + 打码 0×20 + 活跃 10/20=50%×15 + 近期 ≤3 天=100%×10
  // = (5000×30 + 5000×25 + 0 + 5000×15 + 10000×10) / 100 / 100 = 45
  const r = scoreDimension('value', DEFAULT_PROFILE_CONFIG, lookupOf({
    'netDeposit:lifetime': { v: 100000n }, 'ggr:lifetime': { v: 25000n },
    'turnover:d30': { v: 0n }, 'activeDays:d30': { v: 10 }, 'recencyDays:lifetime': { v: 1 },
  }), CTX);
  assert.equal(r.score, 45);
});

// ── 价值档与「—」 ─────────────────────────────────────────────────────────────

test('valueBandOf:档位边界(70/45/20)', () => {
  const bands = DEFAULT_PROFILE_CONFIG.valueBands;
  assert.equal(valueBandOf(70, bands), 'S');
  assert.equal(valueBandOf(69, bands), 'A');
  assert.equal(valueBandOf(45, bands), 'A');
  assert.equal(valueBandOf(44, bands), 'B');
  assert.equal(valueBandOf(20, bands), 'B');
  assert.equal(valueBandOf(19, bands), 'C');
  assert.equal(valueBandOf(0, bands), 'C');
  assert.equal(valueBandOf(null, bands), 'none');
});

test('「—」规则:从未充值且从未下注 → noData + band none(有其一则正常打分)', () => {
  const empty = scoreValueAxis(DEFAULT_PROFILE_CONFIG, lookupOf({}), { ...CTX, everDeposited: false, everBet: false });
  assert.equal(empty.state, 'noData');
  assert.equal(empty.band, 'none');
  assert.equal(empty.score, null);

  const betOnly = scoreValueAxis(DEFAULT_PROFILE_CONFIG, lookupOf({
    'netDeposit:lifetime': { v: 0n }, 'ggr:lifetime': { v: 1000n },
    'turnover:d30': { v: 50000n }, 'activeDays:d30': { v: 5 }, 'recencyDays:lifetime': { v: 2 },
  }), { ...CTX, everDeposited: false, everBet: true });
  assert.equal(betOnly.state, 'ok');
  assert.notEqual(betOnly.band, 'none');
});

test('安全轴 = 100 − 风险分(反转只在雷达,钳位 0-100)', () => {
  assert.equal(safetyAxisOf(0).score, 100);
  assert.equal(safetyAxisOf(35).score, 65);
  assert.equal(safetyAxisOf(100).score, 0);
});

// ── 生命周期状态机 ────────────────────────────────────────────────────────────

const LC = DEFAULT_PROFILE_CONFIG.lifecycle;

test('生命周期:六态各有一条典型路径', () => {
  assert.equal(lifecycleOf(LC, { ...CTX, tenureDays: 3 }), 'new');
  assert.equal(lifecycleOf(LC, { ...CTX, tenureDays: 10, everBet: false, daysSinceLastBet: null }), 'inactive');
  assert.equal(lifecycleOf(LC, { ...CTX, tenureDays: 60, daysSinceLastBet: 31 }), 'churned');
  assert.equal(lifecycleOf(LC, { ...CTX, tenureDays: 60, daysSinceLastBet: 5, activeDaysRecent: 2, activeDaysPrev: 6 }), 'declining');
  assert.equal(lifecycleOf(LC, { ...CTX, tenureDays: 60, daysSinceLastBet: 1, activeDaysRecent: 6, activeDaysPrev: 6, activeDays30: 10 }), 'mature');
  assert.equal(lifecycleOf(LC, { ...CTX, tenureDays: 15, daysSinceLastBet: 1, activeDaysRecent: 3, activeDaysPrev: 2, activeDays30: 5 }), 'growing');
});

test('生命周期:顺序即优先级(新手压未激活;流失压衰退)', () => {
  // 注册 2 天、从未下注:同时满足 new 与 inactive → new 胜。
  assert.equal(lifecycleOf(LC, { ...CTX, tenureDays: 2, everBet: false, daysSinceLastBet: null }), 'new');
  // 35 天没下注且频次腰斩:churned 与 declining 同时满足 → churned 胜。
  assert.equal(lifecycleOf(LC, { ...CTX, tenureDays: 90, daysSinceLastBet: 35, activeDaysRecent: 0, activeDaysPrev: 6 }), 'churned');
});

test('生命周期:衰退边界为整数比较,前窗为 0 不构成腰斩', () => {
  // declineRatioPct=50:recent×100 < prev×50 才算。prev=6 → recent=3 恰好不衰退(300 == 300)。
  assert.equal(lifecycleOf(LC, { ...CTX, tenureDays: 15, daysSinceLastBet: 1, activeDaysRecent: 3, activeDaysPrev: 6, activeDays30: 5 }), 'growing');
  assert.equal(lifecycleOf(LC, { ...CTX, tenureDays: 15, daysSinceLastBet: 1, activeDaysRecent: 2, activeDaysPrev: 6, activeDays30: 5 }), 'declining');
  assert.equal(lifecycleOf(LC, { ...CTX, tenureDays: 15, daysSinceLastBet: 1, activeDaysRecent: 0, activeDaysPrev: 0, activeDays30: 1 }), 'growing');
});

// ── 配置 fail-closed ─────────────────────────────────────────────────────────

test('默认配置本身必须合法(parse 即校验)', () => {
  assert.equal(ProfileConfigSchema.safeParse(DEFAULT_PROFILE_CONFIG).success, true);
});

function mutated(fn: (c: ProfileConfig) => void): unknown {
  const c = structuredClone(DEFAULT_PROFILE_CONFIG) as ProfileConfig;
  fn(c);
  return c;
}

test('配置校验:非法形状逐条拒绝', () => {
  // 档位线不递减。
  assert.equal(ProfileConfigSchema.safeParse(mutated((c) => { c.valueBands.A = 80; })).success, false);
  // 指标不支持的窗口。
  assert.equal(ProfileConfigSchema.safeParse(mutated((c) => { c.dimensions.value.factors[0].window = 'd30'; })).success, false);
  // linearDown full >= zero。
  assert.equal(ProfileConfigSchema.safeParse(mutated((c) => {
    c.dimensions.stickiness.factors[0].curve = { kind: 'linearDown', full: 9000, zero: 2000 };
  })).success, false);
  // 分段表阈值不递增。
  assert.equal(ProfileConfigSchema.safeParse(mutated((c) => {
    c.dimensions.value.factors[4].curve = { kind: 'buckets', buckets: [{ lte: 7, pct: 100 }, { lte: 3, pct: 60 }] };
  })).success, false);
  // tenureAdjusted 用在金额指标上。
  assert.equal(ProfileConfigSchema.safeParse(mutated((c) => { c.dimensions.value.factors[0].tenureAdjusted = true; })).success, false);
  // 金额指标的满分线写成数字(单位错位)。
  assert.equal(ProfileConfigSchema.safeParse(mutated((c) => {
    c.dimensions.value.factors[0].curve = { kind: 'linearCap', cap: 200000 };
  })).success, false);
  // 生命周期:新手天数 ≥ 流失窗。
  assert.equal(ProfileConfigSchema.safeParse(mutated((c) => { c.lifecycle.newDays = 30; })).success, false);
});

// ── 「停用价值维度」必须表达不出来(2026-07-29 审查 P1)─────────────────────────
// 停用它会让指标不再加载 → 全体算成无数据 → 档位统统落「—」→ 按价值定向的活动与群发
// 静默停不发。所以配置层直接拒绝,读侧回退默认继续算分(**绝不抹档**)。
// 证伪:把 ValueDimensionSchema 的 `enabled: z.literal(true)` 改回 `z.boolean()`,本测试红。

test('价值维度不可停用:配置拒绝 + 读侧回退默认(不抹档)', () => {
  // 用 unknown 塑形:`enabled` 在类型上已被收窄成 true(这本身就是第一道闸),
  // 这里模拟的是**运行时**从库里读到一份停用配置(手改 JSON / 旧数据)。
  const disabled = structuredClone(DEFAULT_PROFILE_CONFIG) as unknown as { dimensions: { value: { enabled: boolean; factors: unknown[] } } };
  disabled.dimensions.value.enabled = false;
  assert.equal(ProfileConfigSchema.safeParse(disabled).success, false, '停用价值维度的配置必须被拒绝');

  // 库里若已存着这样一份(手改 JSON / 旧数据),读侧必须回退默认 + 标记 invalid,
  // 而不是拿着"停用"的配置去跑刷新 —— 后者会把所有人的档位抹成「—」。
  const r = profileConfigOf({ config: { profile: disabled } } as never);
  assert.equal(r.invalid, true, '坏配置必须被标记(计入服务状况,不许静默)');
  assert.equal(r.config.dimensions.value.enabled, true, '回退后价值维度仍启用');
  assert.equal(r.config.dimensions.value.factors.length, DEFAULT_PROFILE_CONFIG.dimensions.value.factors.length);

  // 另外三个维度停用是**正常能力**(抽屉少一张卡),不能被这道闸误伤。
  const noActivity = structuredClone(DEFAULT_PROFILE_CONFIG) as ProfileConfig;
  noActivity.dimensions.activity.enabled = false;
  assert.equal(ProfileConfigSchema.safeParse(noActivity).success, true, '停用活跃维度应当允许');
});

// ── 维度字典(运营可读性:每个键都有人话) ─────────────────────────────────────

test('维度字典覆盖全部轴/状态/档位,且每条都有非空解释', () => {
  for (const k of ['value', 'activity', 'safety', 'bonusHealth', 'stickiness'] as const) {
    assert.ok(DIMENSION_DICT[k].question.length > 4, k);
    assert.ok(DIMENSION_DICT[k].scoreMeaning.length > 4, k);
  }
  for (const k of ['new', 'inactive', 'churned', 'declining', 'mature', 'growing'] as const) {
    assert.ok(LIFECYCLE_DICT[k].label.length > 0 && LIFECYCLE_DICT[k].desc.length > 2, k);
  }
  for (const k of ['S', 'A', 'B', 'C', 'none'] as const) assert.ok(VALUE_BAND_DICT[k].desc.length > 1, k);
  // 黏性轴必须带"不是提现审核依据"的运营提示(PRD 审查 B4/字典约束)。
  assert.ok(DIMENSION_DICT.stickiness.scoreMeaning.includes('不是提现审核依据'));
});
