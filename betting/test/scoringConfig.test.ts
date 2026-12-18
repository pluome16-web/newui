import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ScoringConfigSchema, DEFAULT_SCORING_CONFIG, scoringConfigOf,
} from '../src/lib/scoringConfig';
import { SCORE_KEYS, DEFAULT_WEIGHTS, DEFAULT_CUTS } from '../src/lib/scoringSpec';

// 客户评级的租户配置。这里钉两类东西:
//   ① 存取语义(缺失=默认、坏配置=回退+标记),与 profileConfig 同口径;
//   ② **字段集不许漏** —— 加了评分项却没让它可配,表现是运营在页面上调了没反应、零报错。

const cfg = (over: Record<string, unknown> = {}) => ({
  weights: { ...DEFAULT_WEIGHTS }, cuts: { ...DEFAULT_CUTS }, ...over,
});

test('结构:schema 的顶层键集与默认配置一致', () => {
  const schemaKeys = Object.keys(ScoringConfigSchema.shape).sort();
  const defaultKeys = Object.keys(DEFAULT_SCORING_CONFIG).sort();
  assert.deepEqual(schemaKeys, defaultKeys);
});

test('结构:每个评分项都必须能配权重', () => {
  // 将来加第八项时,漏了这里的表现是「页面上没有它的权重框」或者
  // 「有框但保存时被 zod 剥掉」—— 两种都不报错。
  const parsed = ScoringConfigSchema.parse(cfg());
  assert.deepEqual(Object.keys(parsed.weights).sort(), [...SCORE_KEYS].sort());
});

test('缺失:租户没配过 = 全用默认,且不算 invalid', () => {
  assert.deepEqual(scoringConfigOf({ config: {} }), { config: DEFAULT_SCORING_CONFIG, invalid: false });
  assert.deepEqual(scoringConfigOf({ config: null }), { config: DEFAULT_SCORING_CONFIG, invalid: false });
  assert.deepEqual(scoringConfigOf(null), { config: DEFAULT_SCORING_CONFIG, invalid: false });
  assert.deepEqual(scoringConfigOf(undefined), { config: DEFAULT_SCORING_CONFIG, invalid: false });
});

test('坏配置:回退默认并标 invalid —— 不许静默,也不许停掉整个评级', () => {
  const bad = scoringConfigOf({ config: { scoring: { weights: { e: 999 } } } });
  assert.deepEqual(bad.config, DEFAULT_SCORING_CONFIG, '坏配置该回退默认');
  assert.equal(bad.invalid, true, '必须标出来,调用方要计入服务状况');

  assert.equal(scoringConfigOf({ config: { scoring: 'nonsense' } }).invalid, true);
  assert.equal(scoringConfigOf({ config: { scoring: [] } }).invalid, true);
});

test('校验:权重合计不是 100 一律拒', () => {
  assert.equal(ScoringConfigSchema.safeParse(cfg()).success, true);
  assert.equal(
    ScoringConfigSchema.safeParse(cfg({ weights: { ...DEFAULT_WEIGHTS, e: 31 } })).success,
    false, '合计 101 要拒');
  assert.equal(
    ScoringConfigSchema.safeParse(cfg({ weights: { ...DEFAULT_WEIGHTS, e: 29 } })).success,
    false, '合计 99 要拒');
});

test('校验:少一项权重就拒(不许把漏掉的当 0 处理)', () => {
  const { e, ...rest } = DEFAULT_WEIGHTS;
  assert.equal(ScoringConfigSchema.safeParse(cfg({ weights: rest })).success, false);
});

test('校验:档位线必须递增', () => {
  assert.equal(ScoringConfigSchema.safeParse(cfg({ cuts: { l2: 6000, l3: 4000, l4: 8000 } })).success, false);
  assert.equal(ScoringConfigSchema.safeParse(cfg({ cuts: { l2: 4000, l3: 4000, l4: 8000 } })).success, false);
});

test('校验:未知键被拒,不是被静默剥掉', () => {
  // z.object() 默认会**剥掉**未声明的键且不报错 —— 本项目为此让两道防盗提币的闸
  // 静默失效过。.strict() 把它变成会红的东西。
  const r = ScoringConfigSchema.safeParse(cfg({ mysteryFlag: true }));
  assert.equal(r.success, false, '多余的键必须报错而不是被吃掉');
});

test('往返:默认配置存进去再读出来,逐位相同', () => {
  const stored = { config: { scoring: DEFAULT_SCORING_CONFIG } };
  assert.deepEqual(scoringConfigOf(stored), { config: DEFAULT_SCORING_CONFIG, invalid: false });
});
