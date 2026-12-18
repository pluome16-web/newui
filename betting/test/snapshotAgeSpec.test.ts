import test from 'node:test';
import assert from 'node:assert/strict';
import { snapshotAgoText, isSnapshotStale } from '../src/lib/snapshotAgeSpec';

test('snapshotAgoText:四档边界', () => {
  assert.equal(snapshotAgoText(0), '刚刚');
  assert.equal(snapshotAgoText(59_999), '刚刚');
  assert.equal(snapshotAgoText(60_000), '1 分钟前');
  assert.equal(snapshotAgoText(3_599_999), '59 分钟前');
  assert.equal(snapshotAgoText(3_600_000), '1 小时前');
  assert.equal(snapshotAgoText(86_399_999), '23 小时前');
  assert.equal(snapshotAgoText(86_400_000), '1 天前');
  assert.equal(snapshotAgoText(2 * 86_400_000), '2 天前');
});

test('isSnapshotStale:超过 2 个周期才算过期,1 个周期内的滞后是正常延迟', () => {
  const period = 24 * 3_600_000;
  assert.equal(isSnapshotStale(period, period), false, '刚好 1 个周期 —— 正常延迟,不该标过期');
  assert.equal(isSnapshotStale(2 * period, period), false, '刚好 2 个周期 —— 边界,不该标过期');
  assert.equal(isSnapshotStale(2 * period + 1, period), true, '超过 2 个周期 —— 该标过期');
});
