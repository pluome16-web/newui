import { test } from 'node:test';
import assert from 'node:assert/strict';
import { weekStartUtc, periodStartUtc } from '../src/lib/promoLimitPeriods';

// 限领周期的窗口下界 —— 资金承重件(#219)。这里钉三条:
//  ① 任一时刻只落一个周窗口(start <= t < start+7d),对多个租户 offset;
//  ② 跨日界/周界的两个相邻时刻,分属不同周期,且边界由**租户 tz** 决定(不是服务器 tz);
//  ③ 具体锚定值(UTC+8 的一个已知时刻,周一零点是多少)。

const CN = 480; // UTC+8
const UTC = 0;
const WEEK = 7 * 86_400_000;

test('①任一时刻只落一个周窗口:start <= t < start+7d(多 offset)', () => {
  for (const off of [UTC, CN, -300, 330]) {
    // 扫一整周的每个小时,窗口必须恒定且覆盖当刻
    const base = Date.parse('2026-07-13T00:00:00Z'); // 周一
    for (let h = 0; h < 24 * 7; h++) {
      const t = new Date(base + h * 3_600_000);
      const s = weekStartUtc(t, off).getTime();
      assert.ok(s <= t.getTime() && t.getTime() < s + WEEK, `off=${off} h=${h}:窗口未覆盖当刻`);
    }
  }
});

test('①周内键恒定:同一周任取两刻,周起点相同(每小时重跑幂等的前提)', () => {
  const monday = Date.parse('2026-07-13T09:30:00Z');
  const sameWeek = Date.parse('2026-07-17T22:00:00Z');
  assert.equal(weekStartUtc(new Date(monday), CN).getTime(), weekStartUtc(new Date(sameWeek), CN).getTime());
});

test('②周界锚在租户 tz:UTC+8 的周一凌晨 vs 上周日深夜分属不同周', () => {
  // 2026-07-13 是周一。UTC+8 的 07-13 00:30 = UTC 07-12 16:30。
  const justAfterMondayCN = new Date(Date.parse('2026-07-12T16:30:00Z')); // 租户 07-13 00:30(周一)
  const justBeforeMondayCN = new Date(Date.parse('2026-07-12T15:30:00Z')); // 租户 07-12 23:30(周日)
  const a = weekStartUtc(justAfterMondayCN, CN).getTime();
  const b = weekStartUtc(justBeforeMondayCN, CN).getTime();
  assert.notEqual(a, b, '跨租户周一零点的两刻必须落进不同周');
  assert.equal(a - b, WEEK, '且恰好相差一周');
});

test('②同一 UTC 时刻,不同租户 offset 可能分属不同周', () => {
  const t = new Date(Date.parse('2026-07-12T20:00:00Z')); // UTC 周日晚;UTC+8 已是周一 04:00
  const utcWeek = weekStartUtc(t, UTC).getTime();   // 该周一 = 07-06
  const cnWeek = weekStartUtc(t, CN).getTime();     // 该周一 = 07-13
  assert.notEqual(utcWeek, cnWeek, 'offset 不同 → 周界不同,正是"按租户 tz"的意义');
});

test('③锚定值:UTC+8 下 2026-07-15(周三)所在周,周一零点 = UTC 07-12 16:00', () => {
  const wed = new Date(Date.parse('2026-07-15T05:00:00Z')); // 租户 07-15 13:00 周三
  // 租户 07-13 00:00(周一)= UTC 07-12 16:00
  assert.equal(weekStartUtc(wed, CN).toISOString(), '2026-07-12T16:00:00.000Z');
});

test('periodStartUtc:lifetime 返回 null(不加时间条件),day/week 有下界', () => {
  const now = new Date(Date.parse('2026-07-15T05:00:00Z'));
  assert.equal(periodStartUtc('lifetime', now, CN), null);
  assert.ok(periodStartUtc('day', now, CN) instanceof Date);
  assert.ok(periodStartUtc('week', now, CN) instanceof Date);
  // day 下界必须 <= now < day+1d
  const d = periodStartUtc('day', now, CN)!.getTime();
  assert.ok(d <= now.getTime() && now.getTime() < d + 86_400_000);
  // 周下界 <= 日下界(周一 <= 当日)
  assert.ok(periodStartUtc('week', now, CN)!.getTime() <= d);
});

// ── 批 3:每月重置(2026-09-12)────────────────────────────────────────────
//
// ⚠️ 这一档的判据来自 #219 那次 P0(周返现被按天重发最多 7 次):
// **周期起点必须锚在日历边界上,绝不能锚在「此刻往回 N 天」** ——
// 后者的起点每天都在前移,窗口互相重叠,而两级幂等锚只防同 key 重放、对此完全失效。
// 那次留下的判据是一句话:**同一份输入在明天跑,这个起点会变吗?**
const TZ8 = 480;

test('每月重置:锚在租户本地 1 号 00:00', () => {
  const start = periodStartUtc('month', new Date('2026-09-12T03:00:00Z'), TZ8);
  assert.ok(start);
  // 租户本地 2026-09-01 00:00 = UTC 2026-08-31 16:00
  assert.equal(start!.toISOString(), '2026-08-31T16:00:00.000Z');
});

test('每月重置:同一个月里任何一天算出的起点都相同 —— 起点不许每天前移', () => {
  const days = ['2026-09-01T00:00:00Z', '2026-09-12T03:00:00Z', '2026-09-30T15:59:00Z'];
  const starts = days.map((d) => periodStartUtc('month', new Date(d), TZ8)!.toISOString());
  assert.equal(new Set(starts).size, 1, `同月算出了 ${new Set(starts).size} 个起点:${starts.join(' / ')}`);
});

test('每月重置:跨月会换起点,跨年也对', () => {
  const sep = periodStartUtc('month', new Date('2026-09-05T00:00:00Z'), TZ8)!;
  const oct = periodStartUtc('month', new Date('2026-10-05T00:00:00Z'), TZ8)!;
  assert.notEqual(sep.toISOString(), oct.toISOString(), '跨月没换起点');
  // 1 月的月初:上一年 12 月 31 日 16:00 UTC(+8 时区)
  const jan = periodStartUtc('month', new Date('2027-01-15T00:00:00Z'), TZ8)!;
  assert.equal(jan.toISOString(), '2026-12-31T16:00:00.000Z');
});

test('每月重置:月初边界两侧分属不同周期(按租户时区,不是 UTC)', () => {
  // 租户本地 2026-09-01 00:00 的前一分钟,应该还属于 8 月
  const justBefore = periodStartUtc('month', new Date('2026-08-31T15:59:00Z'), TZ8)!;
  const justAfter = periodStartUtc('month', new Date('2026-08-31T16:01:00Z'), TZ8)!;
  assert.notEqual(justBefore.toISOString(), justAfter.toISOString(),
    '本地月初前后被算成同一个月 —— 按 UTC 判的形态就是这样');
});
