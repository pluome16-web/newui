import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { WageringBasis } from '@prisma/client';
import { depositBonusCents, wageringRequiredCents, type DepositBonusTerms, type WageringTerms } from '../src/lib/promoFormulas';

// 营销体系重构(PRD 2026-07-19-promo-engine)阶段 0 的**行为基线**。
//
// 这些断言固化的是重构前 campaigns.ts 的既有行为,重构期间必须保持全绿;
// 阶段 2a 的 L3 规则引擎 DSL 金额公式也要对着同一组 fixture 断言等价
// (PRD §3.6 第 1 层「纯函数层」等价验证)。改这里的期望值 = 改产品行为。

const PERCENT = (over: Partial<DepositBonusTerms> = {}): DepositBonusTerms => ({
  depositScope: 'EVERY', rewardMode: 'PERCENT', matchPercent: 50, maxBonusCents: null, ...over,
});
const TIERED = (tiers: unknown, over: Partial<DepositBonusTerms> = {}): DepositBonusTerms => ({
  depositScope: 'EVERY', rewardMode: 'TIERED', tiers, maxBonusCents: null, ...over,
});
const FIRST_N = (ladder: unknown, over: Partial<DepositBonusTerms> = {}): DepositBonusTerms => ({
  depositScope: 'FIRST_N', rewardMode: 'PERCENT', ladder, maxBonusCents: null, ...over,
});

// ── PERCENT ────────────────────────────────────────────────────────────────
test('PERCENT: 按百分比,整除与截断', () => {
  assert.equal(depositBonusCents(PERCENT(), 10_000n, 1), 5_000n);
  assert.equal(depositBonusCents(PERCENT({ matchPercent: 33 }), 10_000n, 1), 3_300n);
  // 除法向下取整(BigInt 语义),不是四舍五入
  assert.equal(depositBonusCents(PERCENT({ matchPercent: 33 }), 101n, 1), 33n);
  assert.equal(depositBonusCents(PERCENT({ matchPercent: 1 }), 99n, 1), 0n);
});

test('PERCENT: matchPercent 缺省/为 0 → 不发', () => {
  assert.equal(depositBonusCents(PERCENT({ matchPercent: null }), 10_000n, 1), 0n);
  assert.equal(depositBonusCents(PERCENT({ matchPercent: 0 }), 10_000n, 1), 0n);
});

test('PERCENT: maxBonusCents 封顶', () => {
  assert.equal(depositBonusCents(PERCENT({ maxBonusCents: 2_000n }), 10_000n, 1), 2_000n);
  // 未触顶时不受影响
  assert.equal(depositBonusCents(PERCENT({ maxBonusCents: 9_000n }), 10_000n, 1), 5_000n);
});

// ── TIERED ─────────────────────────────────────────────────────────────────
test('TIERED: 取最高命中档,未达最低档 → 0', () => {
  const tiers = [
    { minCents: 10_000, bonusCents: 1_000 },
    { minCents: 50_000, bonusCents: 8_000 },
    { minCents: 20_000, bonusCents: 3_000 }, // 乱序,函数内会排序
  ];
  assert.equal(depositBonusCents(TIERED(tiers), 9_999n, 1), 0n);
  assert.equal(depositBonusCents(TIERED(tiers), 10_000n, 1), 1_000n);
  assert.equal(depositBonusCents(TIERED(tiers), 49_999n, 1), 3_000n);
  assert.equal(depositBonusCents(TIERED(tiers), 999_999n, 1), 8_000n);
});

test('TIERED: 空档位/缺省 → 0;且 TIERED 不受 maxBonus 影响(既有行为)', () => {
  assert.equal(depositBonusCents(TIERED([]), 10_000n, 1), 0n);
  assert.equal(depositBonusCents(TIERED(null), 10_000n, 1), 0n);
  // capBonus 只作用于 PERCENT / FIRST_N 分支 —— 固化这一既有差异
  const tiers = [{ minCents: 1, bonusCents: 9_999 }];
  assert.equal(depositBonusCents(TIERED(tiers, { maxBonusCents: 100n }), 10_000n, 1), 9_999n);
});

// ── FIRST_N(按笔序索引,不是按金额取档)────────────────────────────────
test('FIRST_N: 按笔序取百分比,超出 ladder 长度 → 0', () => {
  const ladder = [100, 50, 20];
  assert.equal(depositBonusCents(FIRST_N(ladder), 10_000n, 1), 10_000n);
  assert.equal(depositBonusCents(FIRST_N(ladder), 10_000n, 2), 5_000n);
  assert.equal(depositBonusCents(FIRST_N(ladder), 10_000n, 3), 2_000n);
  assert.equal(depositBonusCents(FIRST_N(ladder), 10_000n, 4), 0n); // 第 4 笔不在 ladder 内
  assert.equal(depositBonusCents(FIRST_N(ladder), 10_000n, 0), 0n); // index 非法
});

test('FIRST_N: 档位为 0 → 不发;小数百分比四舍五入', () => {
  assert.equal(depositBonusCents(FIRST_N([0, 50]), 10_000n, 1), 0n);
  // Math.round(12.5)=13
  assert.equal(depositBonusCents(FIRST_N([12.5]), 10_000n, 1), 1_300n);
});

test('FIRST_N: 优先级高于 rewardMode —— TIERED 也走 ladder(既有行为)', () => {
  const c: DepositBonusTerms = {
    depositScope: 'FIRST_N', rewardMode: 'TIERED',
    ladder: [50], tiers: [{ minCents: 1, bonusCents: 7_777 }], maxBonusCents: null,
  };
  assert.equal(depositBonusCents(c, 10_000n, 1), 5_000n);
});

test('FIRST_N: 受 maxBonusCents 封顶', () => {
  assert.equal(depositBonusCents(FIRST_N([100], { maxBonusCents: 3_000n }), 10_000n, 1), 3_000n);
});

// ── wageringRequiredCents:三种 basis ───────────────────────────────────────
const W = (basis: WageringBasis, mult: number): WageringTerms => ({ wageringBasis: basis, wageringMultiplier: mult });

test('wagering: BONUS / DEPOSIT / DEPOSIT_PLUS_BONUS 三种基数', () => {
  const bonus = 5_000n, deposit = 10_000n;
  assert.equal(wageringRequiredCents(W('BONUS', 3), bonus, deposit), 15_000n);
  assert.equal(wageringRequiredCents(W('DEPOSIT', 3), bonus, deposit), 30_000n);
  assert.equal(wageringRequiredCents(W('DEPOSIT_PLUS_BONUS', 3), bonus, deposit), 45_000n);
  // 非法/未知基数(仅可能来自脏数据,枚举已挡住编译期)运行时回退到 BONUS
  assert.equal(wageringRequiredCents({ wageringBasis: 'UNKNOWN' as WageringBasis, wageringMultiplier: 3 }, bonus, deposit), 15_000n);
});

test('wagering: 倍数下限为 1(0 与负数都按 1 算)', () => {
  assert.equal(wageringRequiredCents(W('BONUS', 0), 5_000n, 10_000n), 5_000n);
  assert.equal(wageringRequiredCents(W('BONUS', -5), 5_000n, 10_000n), 5_000n);
});

// ── 组合:金额公式输出喂给打码公式(DEPOSIT_PLUS_BONUS 引用前者输出)──────
test('组合:TIERED 奖金 + DEPOSIT_PLUS_BONUS 打码', () => {
  const terms = TIERED([{ minCents: 10_000, bonusCents: 2_000 }]);
  const deposit = 20_000n;
  const bonus = depositBonusCents(terms, deposit, 1);
  assert.equal(bonus, 2_000n);
  assert.equal(wageringRequiredCents(W('DEPOSIT_PLUS_BONUS', 5), bonus, deposit), 110_000n);
});

// ── 边界:两类会**抛异常**的输入(不是返回值行为)────────────────────────
// 重写 DSL 时极易顺手「修好」成返回 0n,届时对基线全绿但线上从「不发奖」
// 变成「发 0 元奖并写 RewardGrant 幂等行」。钉住它们。

test('边界:tiers 是非数组 Json(运营存成 {}) → 抛 TypeError', () => {
  assert.throws(() => depositBonusCents(TIERED({} as unknown), 10_000n, 1), TypeError);
});

test('边界:tiers 元素含小数 bonusCents → BigInt 抛 RangeError', () => {
  assert.throws(() => depositBonusCents(TIERED([{ minCents: 1, bonusCents: 100.5 }]), 10_000n, 1), RangeError);
});

test('边界:wageringMultiplier 非整数 → BigInt 抛 RangeError', () => {
  assert.throws(() => wageringRequiredCents(W('BONUS', 1.5), 5_000n, 10_000n), RangeError);
});

test('边界:ladder 含 null 元素 → 该档不发(!pct 命中)', () => {
  assert.equal(depositBonusCents(FIRST_N([null, 50] as unknown), 10_000n, 1), 0n);
  assert.equal(depositBonusCents(FIRST_N([null, 50] as unknown), 10_000n, 2), 5_000n);
});

test('边界:ladder 含负数 pct → 不发(pct<=0 分支,与 pct=0 不同判据)', () => {
  assert.equal(depositBonusCents(FIRST_N([-10]), 10_000n, 1), 0n);
});
