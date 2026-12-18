import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateFundsHold, DEFAULT_NEGATIVE_BALANCE_THRESHOLD_CENTS } from '../src/lib/fundsHoldSpec';

// 玩家资金保护态(PRD 2026-09-05 §3.3,PO Q9=A / Q10=A)。
// 四条主路径**分开断言**:合并的话,拆掉「unanchored_credit 不自动解除」那一条
// 仍会因为别的分支先返回 unchanged 而绿 —— 而那一条正是最承重的(它拆了就是钱能被提走)。

const T = DEFAULT_NEGATIVE_BALANCE_THRESHOLD_CENTS; // -10000 分 = -$100

test('① 余额跌破阈值 → 进保护态(原因 negative_balance)', () => {
  const v = evaluateFundsHold({
    balanceCents: -12_000n, negativeBalanceThresholdCents: T, currentReason: null, event: 'debit',
  });
  assert.deepEqual(v, { next: 'enter', reason: 'negative_balance' });
});

test('② 入账后余额抵平(≥0)→ 自动解除', () => {
  const v = evaluateFundsHold({
    balanceCents: 500n, negativeBalanceThresholdCents: T, currentReason: 'negative_balance', event: 'credit',
  });
  assert.deepEqual(v, { next: 'clear' });
});

test('③ 原因是 unanchored_credit → **永不自动解除**,只人工', () => {
  const v = evaluateFundsHold({
    balanceCents: 1_000_000n, negativeBalanceThresholdCents: T, currentReason: 'unanchored_credit', event: 'credit',
  });
  assert.deepEqual(v, { next: 'unchanged' }, '无锚入账挂上的保护态,玩家充一笔钱不该把它冲掉');
});

test('④ 余额为负但还没跌破阈值 → 不变', () => {
  const v = evaluateFundsHold({
    balanceCents: -5_000n, negativeBalanceThresholdCents: T, currentReason: null, event: 'debit',
  });
  assert.deepEqual(v, { next: 'unchanged' }, '负余额本身拒下注(账本防穿透),但还不到挂保护态的程度');
});

test('无锚入账超阈 → 进保护态(原因 unanchored_credit)', () => {
  const v = evaluateFundsHold({
    balanceCents: 500_000n, negativeBalanceThresholdCents: T, currentReason: null, event: 'unanchoredCreditOverLimit',
  });
  assert.deepEqual(v, { next: 'enter', reason: 'unanchored_credit' });
});

test('无锚入账超阈时,盖过已有的 negative_balance —— 取严的那一档', () => {
  // 留成 negative_balance 的话,玩家充一笔钱就自动解除了,
  // 而「这笔无锚入账要人工看」这件事被悄悄冲掉,零报错。
  const v = evaluateFundsHold({
    balanceCents: -20_000n, negativeBalanceThresholdCents: T,
    currentReason: 'negative_balance', event: 'unanchoredCreditOverLimit',
  });
  assert.deepEqual(v, { next: 'enter', reason: 'unanchored_credit' });
});

test('已经是 unanchored_credit 时再超阈 → 不变(不反复改写 fundsHoldAt)', () => {
  const v = evaluateFundsHold({
    balanceCents: 0n, negativeBalanceThresholdCents: T,
    currentReason: 'unanchored_credit', event: 'unanchoredCreditOverLimit',
  });
  assert.deepEqual(v, { next: 'unchanged' });
});

test('存量玩家(三列为 NULL)= 无保护态,余额正常时什么都不做', () => {
  // 三列可空、不回填,存量 8 个玩家全是 NULL —— 这是对的初值,本条钉住它不会误触发。
  const v = evaluateFundsHold({
    balanceCents: 820_530n, negativeBalanceThresholdCents: T, currentReason: null, event: 'credit',
  });
  assert.deepEqual(v, { next: 'unchanged' });
});

test('扣款事件不触发解除 —— 只有入账能让余额从负变正', () => {
  const v = evaluateFundsHold({
    balanceCents: 100n, negativeBalanceThresholdCents: T, currentReason: 'negative_balance', event: 'debit',
  });
  assert.deepEqual(v, { next: 'unchanged' }, '拿扣款去判解除,只会在读到陈旧余额时误解除');
});

test('阈值配成 0:任何负余额都进保护,但余额恰好为 0 的正常玩家不进', () => {
  // 「≤ 阈值」在阈值为 0 时会把新号、刚提完款的玩家全挂上 —— 所以判定同时要求余额真的为负。
  const zero = evaluateFundsHold({ balanceCents: 0n, negativeBalanceThresholdCents: 0n, currentReason: null, event: 'debit' });
  assert.deepEqual(zero, { next: 'unchanged' }, '零余额不是负余额');
  const neg = evaluateFundsHold({ balanceCents: -1n, negativeBalanceThresholdCents: 0n, currentReason: null, event: 'debit' });
  assert.deepEqual(neg, { next: 'enter', reason: 'negative_balance' });
});

test('恰好等于阈值 → 进保护态(「跌到它以下」含等于)', () => {
  const v = evaluateFundsHold({ balanceCents: T, negativeBalanceThresholdCents: T, currentReason: null, event: 'debit' });
  assert.deepEqual(v, { next: 'enter', reason: 'negative_balance' });
});

test('本层无 IO、无 server-only', () => {
  const src = readFileSync(new URL('../src/lib/fundsHoldSpec.ts', import.meta.url), 'utf8');
  const imports = [...src.matchAll(/^\s*import\s.*$/gm)].map((m) => m[0]).join('\n');
  assert.ok(src.length > 1000, '源文件没读到 —— 守卫在空转');
  assert.doesNotMatch(imports, /['"]server-only['"]|prisma/, '判定层带了 IO,单测会整个文件中止');
});
