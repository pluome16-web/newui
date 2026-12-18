import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  dayKeyOf, addDays, reviewPeriodOf, windowKeys, windowRange, asOfUtc, daysBetween,
  SCORING_WINDOWS, type ScoringWindow,
} from '../src/lib/scoringPeriods';
import { tenantDayKey } from '../src/lib/cashbackPeriods';
import { dateRangeToUtc } from '../src/lib/fundsListSpec';

// 客户评级的日历窗口(PRD 2026-09-14-advanced-scoring §3.1)。
//
// 这里钉的不是「实现长什么样」,是两条不变量:
//   ① 同一份输入在明天跑,月度周期键不变、日窗口整体平移一天 —— 可复算的前提;
//   ② W0/W1/W2 三个七天窗口两两不重叠、且连续覆盖 D 之前的 21 天 ——
//      重叠的话跨周留存模式(110/101/111)会把同一天数两次。
//
// ⚠️ 照 `cashbackPeriods.test.ts` 的先例,**不变量跑在多个时区上**。
// 只测 480 的话,接第一个非 UTC+8 租户时才会发现问题。
const TZS = [0, 480, -300, 330, 720, -660];

// 固定日期,**不从 Date.now() 派生**。本项目在夹具上栽过:
// 日期锚从「今天」算,月末三天必红而其余日子全绿(e2e-cryptogame-settlement)。
const MID_MONTH = '2026-05-14';
const MONTH_END = '2026-05-31';
const YEAR_END = '2026-12-31';
const LEAP_EDGE = '2028-03-01'; // 前一天是 2 月 29

test('日期键:与仓库原有实现交叉验证(两份实现必须同答案)', () => {
  // scoringPeriods 刻意不 import cashbackPeriods(后者带 server-only,
  // 会让客户端边界守卫红)。代价是同一段逻辑两份实现 —— 这条用例是它的锚。
  const moments = [
    '2026-05-14T00:00:00Z', '2026-05-14T15:59:59Z', '2026-05-14T16:00:00Z',
    '2026-12-31T23:59:59Z', '2028-02-29T12:00:00Z', '2026-01-01T00:00:00Z',
  ];
  for (const tz of TZS) {
    for (const iso of moments) {
      const at = new Date(iso);
      assert.equal(dayKeyOf(at, tz), tenantDayKey(at, tz), `tz=${tz} at=${iso}`);
    }
  }
});

test('日期键:跨过租户午夜就进下一天', () => {
  // UTC+8:UTC 15:59 还是当天,16:00 就是次日 00:00。
  assert.equal(dayKeyOf(new Date('2026-05-14T15:59:59Z'), 480), '2026-05-14');
  assert.equal(dayKeyOf(new Date('2026-05-14T16:00:00Z'), 480), '2026-05-15');
  // UTC-5:UTC 04:59 还算前一天。
  assert.equal(dayKeyOf(new Date('2026-05-14T04:59:59Z'), -300), '2026-05-13');
  assert.equal(dayKeyOf(new Date('2026-05-14T05:00:00Z'), -300), '2026-05-14');
});

test('平移:跨月、跨年、闰日都对', () => {
  assert.equal(addDays(MID_MONTH, 1), '2026-05-15');
  assert.equal(addDays(MONTH_END, 1), '2026-06-01');
  assert.equal(addDays('2026-06-01', -1), MONTH_END);
  assert.equal(addDays(YEAR_END, 1), '2027-01-01');
  assert.equal(addDays(LEAP_EDGE, -1), '2028-02-29');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28'); // 非闰年
});

test('不变量①:明天再跑 —— 月度键不变,日窗口整体平移一天', () => {
  const today = MID_MONTH;
  const tomorrow = addDays(today, 1);

  assert.equal(reviewPeriodOf(today), reviewPeriodOf(tomorrow), '月中跨一天不该换期');
  assert.equal(reviewPeriodOf(today), '2026-05');

  for (const w of SCORING_WINDOWS) {
    const a = windowKeys(today, w);
    const b = windowKeys(tomorrow, w);
    assert.equal(addDays(a.fromKey, 1), b.fromKey, `${w} 起点该平移一天`);
    assert.equal(addDays(a.toKey, 1), b.toKey, `${w} 止点该平移一天`);
  }
});

test('不变量①:月末跨过去,周期键才换期', () => {
  assert.equal(reviewPeriodOf(MONTH_END), '2026-05');
  assert.equal(reviewPeriodOf(addDays(MONTH_END, 1)), '2026-06');
  assert.equal(reviewPeriodOf(YEAR_END), '2026-12');
  assert.equal(reviewPeriodOf(addDays(YEAR_END, 1)), '2027-01');
});

test('不变量②:W0/W1/W2 两两不重叠,且连续覆盖 D 之前的 21 天', () => {
  for (const asOf of [MID_MONTH, MONTH_END, YEAR_END, LEAP_EDGE]) {
    const seen = new Map<string, ScoringWindow>();
    for (const w of ['w0', 'w1', 'w2'] as const) {
      const { fromKey, toKey } = windowKeys(asOf, w);
      assert.equal(daysBetween(fromKey, toKey), 6, `${w} 该正好含 7 天(含端相差 6)`);
      for (let i = 0; i <= 6; i++) {
        const day = addDays(fromKey, i);
        const prev = seen.get(day);
        assert.equal(prev, undefined, `asOf=${asOf}: ${day} 同时落在 ${prev} 与 ${w} 里`);
        seen.set(day, w);
      }
    }
    assert.equal(seen.size, 21, `asOf=${asOf}: 三个窗口该覆盖 21 个不同的日子`);
    // 且必须紧贴 D 往前,不留缝也不含 D 当天
    assert.equal(seen.has(asOf), false, 'D 当天不许落在任何窗口里');
    assert.equal(seen.has(addDays(asOf, -1)), true, 'D 前一天必须被 W0 覆盖');
    assert.equal(seen.has(addDays(asOf, -21)), true, '第 21 天前必须被 W2 覆盖');
    assert.equal(seen.has(addDays(asOf, -22)), false, '第 22 天前不该被覆盖');
  }
});

test('窗口不含 D 当天:W0 的右开边界正好等于 D 的零点', () => {
  // 含 D 当天的话,同一个玩家的分数会在一天之内随着他继续下注不断变 ——
  // 而「可复算」要求同一个 D 出同一个分。
  for (const tz of TZS) {
    for (const asOf of [MID_MONTH, MONTH_END, YEAR_END]) {
      const d = asOfUtc(asOf, tz);
      for (const w of ['w0', 'm30', 'h90'] as const) {
        assert.equal(windowRange(asOf, w, tz).lt.getTime(), d.getTime(),
          `tz=${tz} asOf=${asOf} ${w}: 右界该正好是 D 的零点`);
      }
    }
  }
});

test('窗口长度:m30 = 30 天,h90 = 90 天,w1 紧接 w0 之前', () => {
  for (const tz of TZS) {
    const DAY = 86_400_000;
    const m30 = windowRange(MID_MONTH, 'm30', tz);
    assert.equal((m30.lt.getTime() - m30.gte.getTime()) / DAY, 30);
    const h90 = windowRange(MID_MONTH, 'h90', tz);
    assert.equal((h90.lt.getTime() - h90.gte.getTime()) / DAY, 90);
    const w0 = windowRange(MID_MONTH, 'w0', tz);
    const w1 = windowRange(MID_MONTH, 'w1', tz);
    assert.equal(w1.lt.getTime(), w0.gte.getTime(), 'w1 的右界该正好接上 w0 的左界');
  }
});

test('asOfUtc:租户时区的零点,不是 UTC 零点', () => {
  assert.equal(asOfUtc('2026-05-14', 480).toISOString(), '2026-05-13T16:00:00.000Z');
  assert.equal(asOfUtc('2026-05-14', 0).toISOString(), '2026-05-14T00:00:00.000Z');
  assert.equal(asOfUtc('2026-05-14', -300).toISOString(), '2026-05-14T05:00:00.000Z');
});

test('daysBetween:关系时长与「满不满 30 天」的判据', () => {
  assert.equal(daysBetween('2026-05-01', '2026-05-01'), 0);
  assert.equal(daysBetween('2026-05-01', '2026-05-31'), 30);
  assert.equal(daysBetween('2026-05-01', '2026-07-30'), 90);
  assert.equal(daysBetween('2028-02-28', '2028-03-01'), 2, '闰年 2 月 29 要算进去');
  assert.equal(daysBetween('2026-02-28', '2026-03-01'), 1, '非闰年没有 29 号');
  assert.equal(daysBetween('2026-12-31', '2027-01-01'), 1, '跨年');
});

test('零点换算:与仓库原有实现交叉验证(asOfUtc vs dateRangeToUtc)', () => {
  // windowRange 原先调 dateRangeToUtc,但那个函数返回 `undefined`,收窄它就得抛错。
  // 改成自己算之后,这条用例是两份实现一致的锚 —— 少了它,
  // 「同一个日期键在两条路径上落到不同时刻」不会有任何东西发声。
  for (const tz of TZS) {
    for (const key of [MID_MONTH, MONTH_END, YEAR_END, LEAP_EDGE, '2026-01-01']) {
      const mine = asOfUtc(key, tz);
      const theirs = dateRangeToUtc(key, key, tz).gte;
      assert.equal(mine.getTime(), theirs?.getTime(), `tz=${tz} key=${key}`);
    }
  }
});
