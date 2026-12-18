import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STATS_WINDOWS, TREND_DAYS, clampStatsDays, completionBps, costRateBps,
  dayKeySeries, shiftDayKey, statsDayKey, statsWindowStart, trendRange, trendStartUtc,
} from '../src/lib/promoStatsSpec';

// 活动下钻的**口径**单测(纪律 ②ˣ:判定要能喂真实值跑,不能只靠跑一次真实聚合来验)。
// 窗口与归日算错的后果不是报错,是**同一条活动在两个页面显示两个数字**,而两处单看都对。

const TZ8 = 480;   // UTC+8(默认)
const TZW = -300;  // UTC-5(西半球租户 —— 只测东八区会让「平移方向写反」照样绿)

// ── 窗口天数夹取 ────────────────────────────────────────────────────────────
test('合法窗口原样返回;**非法值一律落回全期**(不落回某个默认天数)', () => {
  for (const d of STATS_WINDOWS) assert.equal(clampStatsDays(d), d);
  assert.equal(clampStatsDays('30'), 30, '查询串是字符串,要能收');
  for (const bad of [undefined, null, 0, -7, 31, 999, Number.NaN, Infinity, 'abc', {}, []]) {
    assert.equal(clampStatsDays(bad), null, `脏值 ${JSON.stringify(bad)} 应落回全期`);
  }
});

test('**落回全期而不是 30 天**是承重的:少显示存量没有任何信号', () => {
  // 若哪天有人把兜底改成 30,这条会红 —— 那个改动的表现是"运营看到的数悄悄变小了"
  assert.equal(clampStatsDays('bogus'), null);
});

// ── 归日:租户墙钟 ──────────────────────────────────────────────────────────
test('归日按租户时区,东西两个半球都要对(只测一边会让平移方向写反照样绿)', () => {
  const at = new Date('2026-08-08T22:00:00Z');
  assert.equal(statsDayKey(at, TZ8), '2026-08-09', 'UTC+8 的 22:00Z 已是次日 06:00');
  assert.equal(statsDayKey(at, TZW), '2026-08-08', 'UTC-5 的 22:00Z 是当日 17:00');
  assert.equal(statsDayKey(at, 0), '2026-08-08', 'UTC 租户');
});

test('日键平移按**日历天**算,跨月/跨年不出错', () => {
  assert.equal(shiftDayKey('2026-08-08', 1), '2026-08-09');
  assert.equal(shiftDayKey('2026-08-01', -1), '2026-07-31', '跨月');
  assert.equal(shiftDayKey('2026-01-01', -1), '2025-12-31', '跨年');
  assert.equal(shiftDayKey('2024-02-28', 1), '2024-02-29', '闰日');
  assert.equal(shiftDayKey('2026-08-08', 0), '2026-08-08');
});

// ── 窗口下界 ────────────────────────────────────────────────────────────────
test('全期 = 无下界(null),查询据此整段不加时间条件', () => {
  assert.equal(statsWindowStart(new Date('2026-08-08T10:00:00Z'), null, TZ8), null);
});

test('**近 N 天含今天**,且锚在租户本地的自然日 00:00 上', () => {
  const now = new Date('2026-08-08T10:00:00Z'); // 租户本地 08-08 18:00
  const d7 = statsWindowStart(now, 7, TZ8)!;
  // 含今天 → 从本地 08-02 00:00 起;UTC+8 的本地零点 = 前一天 16:00Z
  assert.equal(d7.toISOString(), '2026-08-01T16:00:00.000Z');
  assert.equal(statsDayKey(d7, TZ8), '2026-08-02', '下界那一刻属于本地 08-02');
  // 7 天窗口 = 08-02…08-08 共 7 个本地日
  assert.equal(dayKeySeries(statsDayKey(d7, TZ8), statsDayKey(now, TZ8)).length, 7);
});

test('**同一份输入过一小时再算,窗口下界不许变**(#219 那类「锚在此刻」的形态)', () => {
  const a = statsWindowStart(new Date('2026-08-08T10:00:00Z'), 30, TZ8)!;
  const b = statsWindowStart(new Date('2026-08-08T11:00:00Z'), 30, TZ8)!;
  assert.equal(a.getTime(), b.getTime(), '窗口每小时都在前移 = 同一笔发放会落进不同窗口');
});

test('跨过租户日界时窗口才前移一天(而不是跟着 UTC 日界走)', () => {
  const before = statsWindowStart(new Date('2026-08-08T15:59:00Z'), 7, TZ8)!; // 本地 08-08 23:59
  const after = statsWindowStart(new Date('2026-08-08T16:01:00Z'), 7, TZ8)!;  // 本地 08-09 00:01
  assert.equal(after.getTime() - before.getTime(), 86_400_000, '过了租户零点才推进一天');
});

// ── 趋势区间与零填充 ────────────────────────────────────────────────────────
test('趋势区间恰好 30 天且右端是租户本地的今天', () => {
  const now = new Date('2026-08-08T22:00:00Z'); // 本地已是 08-09
  const { fromKey, toKey } = trendRange(now, TZ8);
  assert.equal(toKey, '2026-08-09');
  assert.equal(fromKey, '2026-07-11');
  assert.equal(dayKeySeries(fromKey, toKey).length, TREND_DAYS);
});

test('趋势下界与区间同源(各算一遍必然漂)', () => {
  const now = new Date('2026-08-08T22:00:00Z');
  assert.equal(statsDayKey(trendStartUtc(now, TZ8), TZ8), trendRange(now, TZ8).fromKey);
});

test('日键序列含两端;from > to 返回空;有上限不会失控', () => {
  assert.deepEqual(dayKeySeries('2026-08-06', '2026-08-08'), ['2026-08-06', '2026-08-07', '2026-08-08']);
  assert.deepEqual(dayKeySeries('2026-08-08', '2026-08-08'), ['2026-08-08'], '同一天 = 一个点');
  assert.deepEqual(dayKeySeries('2026-08-09', '2026-08-08'), [], '倒序返回空,不是死循环');
  assert.equal(dayKeySeries('2020-01-01', '2026-08-08').length, 400, '上限 400 兜住日键算错');
});

// ── 比率:分母为 0 不许出 NaN/Infinity ──────────────────────────────────────
test('**分母为 0 一律返回 0**(NaN 渲染出来是「NaN%」,Infinity 是「∞%」)', () => {
  assert.equal(costRateBps(0n, 0n), 0);
  assert.equal(costRateBps(0n, 500n), 0, '没发放却有兑付 = 数据异常,不许算出 Infinity');
  assert.equal(completionBps(0, 0), 0);
  assert.equal(completionBps(3, 0), 0);
});

test('成本率 = 实际成本 / 名义发放(基点)', () => {
  assert.equal(costRateBps(10_000n, 3_000n), 3000, '30%');
  assert.equal(costRateBps(10_000n, 10_000n), 10000, '100%');
  assert.equal(costRateBps(3n, 1n), 3333, '除不尽四舍五入到基点');
});

test('完成率 = 打码完成笔数 / 总笔数(基点)', () => {
  assert.equal(completionBps(1, 4), 2500);
  assert.equal(completionBps(4, 4), 10000);
  assert.equal(completionBps(1, 3), 3333);
});

test('比率用的是**大数安全**的换算(金额是 BigInt,直接相除会炸)', () => {
  const huge = 9_007_199_254_740_993n; // > Number.MAX_SAFE_INTEGER
  assert.equal(costRateBps(huge, huge / 2n), 5000, '超大金额下仍是 50%');
});
