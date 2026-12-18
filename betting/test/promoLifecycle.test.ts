import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALLOWED, canTransition, assertTransition, isLiveStatus, PromoLifecycleError } from '../src/lib/promoLifecycle';

// 状态机的**四态**契约(2026-07-24 起:草稿 / 生效中 / 已暂停 / 已结束)。
// 这些断言不是复述实现,它们钉的是三条会出事的性质:
//   ① 可发钱的状态只有一个 —— 多一个就是"看起来生效实际不发/发了没人知道"的静默态;
//   ② 从任何非终态都到得了 ENDED —— 否则出问题的规则关不掉;
//   ③ 暂停后有回到可编辑态的路 —— 否则「暂停 → 改配置」把规则锁死(#228)。

test('可发真钱的状态有且只有 ACTIVE', () => {
  const live = (['DRAFT', 'ACTIVE', 'PAUSED', 'ENDED'] as const).filter(isLiveStatus);
  assert.deepEqual(live, ['ACTIVE']);
});

test('放行的转移正好是这七条(多一条少一条都要显式改这里)', () => {
  assert.deepEqual([...ALLOWED].map((p) => p.join('→')).sort(), [
    'ACTIVE→ENDED', 'ACTIVE→PAUSED', 'DRAFT→ACTIVE', 'DRAFT→ENDED',
    'PAUSED→ACTIVE', 'PAUSED→DRAFT', 'PAUSED→ENDED',
  ]);
});

test('ENDED 是终态:进得去出不来', () => {
  for (const from of ['DRAFT', 'ACTIVE', 'PAUSED'] as const) {
    assert.equal(canTransition(from, 'ENDED'), true, `${from} 必须能关停`);
  }
  for (const to of ['DRAFT', 'ACTIVE', 'PAUSED'] as const) {
    assert.equal(canTransition('ENDED', to), false, '已结束的规则不得复活(已发 grant 的归属靠它稳定)');
  }
});

test('暂停后有逃生口:PAUSED → DRAFT 可达(#228)', () => {
  // 没有这一条时「暂停 → 改配置」会锁死:PAUSED 不可编辑,而唯一出路只剩不可逆的 ENDED。
  assert.equal(canTransition('PAUSED', 'DRAFT'), true);
});

test('非法转移抛错而不是静默忽略', () => {
  assert.throws(() => assertTransition('ENDED', 'ACTIVE'), PromoLifecycleError);
  assert.throws(() => assertTransition('DRAFT', 'PAUSED'), /非法状态转移/);
});
