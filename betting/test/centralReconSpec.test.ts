import { test } from 'node:test';
import assert from 'node:assert/strict';
import { centralReconState } from '../src/lib/centralReconSpec';

// 纯层判据(无 IO),T16「中心链上对账饿死」§4「先证明测量工具是对的」——
// 逐格断言,不合成「至少一项」(纪律 ②ˣ)。

test('无实例:状态词「无实例」,不许套用「正常」', () => {
  const st = centralReconState({ instances: 0, objects: 0, consistent: 0, mismatched: 0, unresolvable: 0, pending: 0 });
  assert.equal(st.statusLabel, '无实例');
  assert.match(st.detail, /无实例/);
});

test('有实例、无对象:状态词「无对象」,不是「无实例」', () => {
  const st = centralReconState({ instances: 3, objects: 0, consistent: 0, mismatched: 0, unresolvable: 0, pending: 0 });
  assert.equal(st.statusLabel, '无对象');
  assert.match(st.detail, /无对象/);
  assert.doesNotMatch(st.detail, /无实例/);
});

test('四个数各自非零、其余为零 —— 说明里数字对得上', () => {
  const st = centralReconState({ instances: 2, objects: 10, consistent: 4, mismatched: 1, unresolvable: 3, pending: 2 });
  assert.equal(st.statusLabel, null, '有对象时不许再顶着「无实例/无对象」的标签词');
  assert.equal(st.detail, '一致 4 · 不一致 1 · 核不了 3 · 待判 2');
});

test('四个数各自为零的单独组合 —— 逐格断言,不许「至少一项非零就算过」', () => {
  const onlyConsistent = centralReconState({ instances: 1, objects: 5, consistent: 5, mismatched: 0, unresolvable: 0, pending: 0 });
  assert.equal(onlyConsistent.detail, '一致 5 · 不一致 0 · 核不了 0 · 待判 0');
  const onlyMismatched = centralReconState({ instances: 1, objects: 5, consistent: 0, mismatched: 5, unresolvable: 0, pending: 0 });
  assert.equal(onlyMismatched.detail, '一致 0 · 不一致 5 · 核不了 0 · 待判 0');
  const onlyUnresolvable = centralReconState({ instances: 1, objects: 5, consistent: 0, mismatched: 0, unresolvable: 5, pending: 0 });
  assert.equal(onlyUnresolvable.detail, '一致 0 · 不一致 0 · 核不了 5 · 待判 0');
  const onlyPending = centralReconState({ instances: 1, objects: 5, consistent: 0, mismatched: 0, unresolvable: 0, pending: 5 });
  assert.equal(onlyPending.detail, '一致 0 · 不一致 0 · 核不了 0 · 待判 5');
});

test('instances = 0 的判据排在 objects = 0 之前(D-470 判据顺序)', () => {
  // 理论上 instances=0 时 objects 恒为 0,这里单独断言顺序本身,免得以后改成
  // 「先看 objects」这种看起来等价、实则在无实例又意外带了脏 objects 值时会判错的写法。
  const st = centralReconState({ instances: 0, objects: 3, consistent: 0, mismatched: 0, unresolvable: 0, pending: 3 });
  assert.equal(st.statusLabel, '无实例', 'instances=0 时不许被 objects 非零带偏,先判无实例');
});
