import test from 'node:test';
import assert from 'node:assert/strict';
import { shiftDateKey, shiftMonthKey, statsDateKey, statsPlan } from '../src/lib/playerStatsPeriods';
import { rebateDateKey } from '../src/lib/rebate';

const TZ8 = 480;
const TZM5 = -300;

test('日期键与全站结算时区口径一致', () => {
  for (const iso of ['2026-07-25T15:59:00Z', '2026-07-25T16:00:00Z', '2026-01-01T00:00:00Z']) {
    const now = new Date(iso);
    for (const tz of [TZ8, TZM5, 0]) assert.equal(statsDateKey(now, tz), rebateDateKey(now, tz));
  }
});

test('近 7 天含今天并补齐连续七个日桶', () => {
  const plan = statsPlan('7d', new Date('2026-07-02T03:00:00Z'), TZ8);
  assert.equal(plan.granularity, 'day');
  assert.equal(plan.fromKey, '2026-06-26');
  assert.equal(plan.toKey, '2026-07-02');
  assert.equal(plan.buckets.length, 7);
  assert.deepEqual(plan.buckets.map((b) => b.key), [
    '2026-06-26', '2026-06-27', '2026-06-28', '2026-06-29', '2026-06-30', '2026-07-01', '2026-07-02',
  ]);
  assert.ok(plan.seriesStart <= new Date('2026-06-25T16:00:00Z'));
  assert.equal(plan.seriesEnd.toISOString(), '2026-07-02T16:00:00.000Z');
});

test('近 30 天是滚动日历窗口，按日返回 30 个桶', () => {
  const plan = statsPlan('30d', new Date('2026-03-01T08:00:00Z'), 0);
  assert.equal(plan.fromKey, '2026-01-31');
  assert.equal(plan.buckets.length, 30);
  assert.equal(plan.buckets[0].label, '01-31');
  assert.equal(plan.buckets.at(-1)?.label, '03-01');
});

test('累计汇总覆盖全部历史，图表固定最近 12 个自然月', () => {
  const plan = statsPlan('all', new Date('2026-02-18T04:00:00Z'), TZ8);
  assert.equal(plan.granularity, 'month');
  assert.equal(plan.summaryStart, null);
  assert.equal(plan.fromKey, '2025-03');
  assert.equal(plan.toKey, '2026-02');
  assert.equal(plan.buckets.length, 12);
  assert.deepEqual(plan.buckets.map((b) => b.key), [
    '2025-03', '2025-04', '2025-05', '2025-06', '2025-07', '2025-08',
    '2025-09', '2025-10', '2025-11', '2025-12', '2026-01', '2026-02',
  ]);
  assert.equal(plan.buckets[0].label, '3 月');
  assert.equal(plan.buckets.at(-1)?.label, '2 月');
});

test('日期与月份平移跨月跨年不产生非法键', () => {
  assert.equal(shiftDateKey('2026-03-01', -1), '2026-02-28');
  assert.equal(shiftMonthKey('2026-01', -1), '2025-12');
  assert.equal(shiftMonthKey('2025-12', 2), '2026-02');
});
