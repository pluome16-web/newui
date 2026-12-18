import test from 'node:test';
import assert from 'node:assert/strict';
import { tenantDayKeysInWindow, netLossAfterDeductions } from '../src/lib/netLossSpec';

// 净亏扣减那一半的**行为**断言(纯层,直接喂数据跑)。
// 源码侧的「取哪一列 / 按哪个时间维度」在 `test/netLossDeduction.test.ts`。

const TZ8 = 480; // UTC+8
const at = (iso: string) => new Date(iso);

test('① 窗口换算成归属日:上一个自然周(租户 UTC+8)恰好是七个日期键', () => {
  // 2026-09-07(周一)00:00 UTC+8 = 2026-09-06T16:00Z
  const start = at('2026-09-06T16:00:00Z');
  const end = at('2026-09-13T16:00:00Z');
  assert.deepEqual(tenantDayKeysInWindow(start, end, TZ8), [
    '2026-09-07', '2026-09-08', '2026-09-09', '2026-09-10',
    '2026-09-11', '2026-09-12', '2026-09-13',
  ]);
});

test('①′ 半开区间:end 正好落在日界上时,那一天**不**算进来', () => {
  // 少了这条,上一期的最后一天会被下一期再扣一次 —— 同一笔返水扣两遍。
  const keys = tenantDayKeysInWindow(at('2026-09-06T16:00:00Z'), at('2026-09-07T16:00:00Z'), TZ8);
  assert.deepEqual(keys, ['2026-09-07']);
});

test('①″ 时区真的在起作用:同一个 UTC 时刻,UTC+8 与 UTC 归到不同的日', () => {
  // 窗口 = 2026-09-07T20:00Z 起一小时。UTC+8 下已是 09-08,UTC 下还是 09-07。
  const start = at('2026-09-07T20:00:00Z');
  const end = at('2026-09-07T21:00:00Z');
  assert.deepEqual(tenantDayKeysInWindow(start, end, TZ8), ['2026-09-08']);
  assert.deepEqual(tenantDayKeysInWindow(start, end, 0), ['2026-09-07']);
});

test('①‴ 空窗口 / 倒置窗口返回空清单(而不是抛或者返回一天)', () => {
  const t = at('2026-09-07T00:00:00Z');
  assert.deepEqual(tenantDayKeysInWindow(t, t, TZ8), []);
  assert.deepEqual(tenantDayKeysInWindow(at('2026-09-08T00:00:00Z'), t, TZ8), []);
});

test('①⁗ 长窗口逐日铺满,不截断也不抛 —— 窗口的对错由调用方负责', () => {
  // 截断的表现是「少扣了几天的返水 → 多发钱」且零信号,所以宁可铺满。
  // 对齐到租户日界的整一年:2026-01-01 00:00 +08 ~ 2027-01-01 00:00 +08。
  const keys = tenantDayKeysInWindow(at('2025-12-31T16:00:00Z'), at('2026-12-31T16:00:00Z'), TZ8);
  assert.equal(keys.length, 365);
  assert.equal(new Set(keys).size, 365, '出现了重复的日期键');
});

test('② 扣减:毛净亏减去各路扣减项', () => {
  const gross = new Map([['u1', 10_000n], ['u2', 3_000n]]);
  const rebate = new Map([['u1', 1_500n]]);
  const bonus = new Map([['u1', 500n], ['u2', 3_000n]]);
  const out = netLossAfterDeductions(gross, [rebate, bonus]);
  assert.equal(out.get('u1'), 8_000n);
  assert.equal(out.get('u2'), 0n);
});

test('②′ **不夹下限 0** —— 扣完转负要原样返回', () => {
  // 夹在这里的话后台今日输赢榜再也看不到赢钱的玩家(那一栏靠负数区分输赢);
  // 「净亏下限 0」是发钱侧的口径,由消费方各自 `> 0n` 过滤时兑现。
  const out = netLossAfterDeductions(new Map([['u1', 1_000n]]), [new Map([['u1', 4_000n]])]);
  assert.equal(out.get('u1'), -3_000n);
});

test('②″ 只出现在扣减项里的玩家也要进结果(不是被丢掉)', () => {
  const out = netLossAfterDeductions(new Map(), [new Map([['u9', 2_000n]])]);
  assert.equal(out.get('u9'), -2_000n);
});

test('②‴ 毛额那张表不许被就地改写', () => {
  const gross = new Map([['u1', 10_000n]]);
  netLossAfterDeductions(gross, [new Map([['u1', 1_000n]])]);
  assert.equal(gross.get('u1'), 10_000n);
});
