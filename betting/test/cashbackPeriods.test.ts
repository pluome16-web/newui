import { test } from 'node:test';
import assert from 'node:assert/strict';
import { previousPeriodTz, currentPeriodTz, periodBoundsOfKey, tenantDayKey, tenantMonthKey } from '../src/lib/cashbackPeriods';

// 亏损返现周期键(#219 + ADR-42 批六)。这里钉的不是"实现长什么样",而是**资金不变量**:
// 同一笔净亏,无论结算任务在哪天、跑多少次,都只能落进一个已结算窗口。
//
// ── 2026-08-12 的升级:不变量现在跑在**多个时区**上 ──────────────────────────
// 原来这些用例只在服务器进程时区下成立,而那等于「在唯一一台机器上成立」。
// 周期键改由租户时区决定之后,不变量必须对**每一个租户可能配的时区**都成立 ——
// 所以下面的循环遍历 TZS。只测 480 的话,接第一个非 UTC+8 租户时才会发现问题,
// 而那时的表现是返现重发(#219 的形态)。
const TZS = [
  { off: 480, name: 'UTC+8 北京' },
  { off: 0, name: 'UTC 伦敦冬令' },
  { off: -300, name: 'UTC-5 纽约冬令' },
  { off: 330, name: 'UTC+5:30 印度(半小时偏移)' },
];

/** 明确的 UTC 时刻。**不用 `new Date(y,m,d)`** —— 那个构造器读进程时区,
 *  用它写的用例会随部署机器漂,正是本批要消灭的东西。 */
const at = (iso: string) => new Date(iso);

/** 把某个 UTC 时刻读成「租户墙钟」的 Date,用来断言"是不是周一 00:00"。 */
const wall = (d: Date, off: number) => new Date(d.getTime() + off * 60_000);

// ── ① 键的形状:不许变 ──────────────────────────────────────────────────────

test('**键的字符串格式逐字不许变** —— 它是幂等锚的一部分,变形 = 存量锚全部失配', () => {
  for (const { off, name } of TZS) {
    const d = previousPeriodTz('DAILY', at('2026-08-12T02:00:00Z'), off);
    const w = previousPeriodTz('WEEKLY', at('2026-08-12T02:00:00Z'), off);
    assert.match(d.key, /^D:\d{4}-\d{2}-\d{2}$/, `${name}:DAILY 键形状变了`);
    assert.match(w.key, /^W:\d{4}-\d{2}-\d{2}~\d{4}-\d{2}-\d{2}$/, `${name}:WEEKLY 键形状变了`);
  }
});

test('**换个时区必须得到不同的键** —— 否则时区参数没真正参与运算,迁移是假的', () => {
  // 2026-08-12T02:00Z:北京是 12 日 10:00(昨天 = 11 日),纽约是 11 日 21:00(昨天 = 10 日)。
  // 只断言"形状对"的话,一个无视 tzOffsetMin 的实现会全绿(纪律 ②⁶)。
  const cn = previousPeriodTz('DAILY', at('2026-08-12T02:00:00Z'), 480);
  const ny = previousPeriodTz('DAILY', at('2026-08-12T02:00:00Z'), -300);
  assert.equal(cn.key, 'D:2026-08-11');
  assert.equal(ny.key, 'D:2026-08-10');
  assert.notEqual(cn.start.getTime(), ny.start.getTime(), '窗口起点也必须跟着时区走');
});

// ── ② 资金不变量:每个时区都要成立 ─────────────────────────────────────────

test('WEEKLY:周内每一天算出的键与窗口完全相同(旧的滚动实现在此变红)', () => {
  for (const { off, name } of TZS) {
    // 取一整周的 7 天(按租户墙钟连续),逐天结算,结果必须逐字节一致。
    const days = [...Array(7)].map((_, i) => at(`2026-07-${20 + i}T12:00:00Z`));
    const first = previousPeriodTz('WEEKLY', days[0], off);
    for (const day of days) {
      const p = previousPeriodTz('WEEKLY', day, off);
      assert.equal(p.key, first.key, `${name}:${day.toISOString()} 的周期键应与本周其余天相同`);
      assert.equal(p.start.getTime(), first.start.getTime(), `${name}:窗口起点必须相同`);
      assert.equal(p.end.getTime(), first.end.getTime(), `${name}:窗口终点必须相同`);
    }
  }
});

test('WEEKLY:窗口是上一个完整自然周 [上周一, 本周一),长度恰好 7 天', () => {
  for (const { off, name } of TZS) {
    const now = at('2026-07-23T12:00:00Z');
    const p = previousPeriodTz('WEEKLY', now, off);
    // 「是不是周一 00:00」要按**租户墙钟**读 —— 按进程时区读的话,
    // 半小时偏移的时区(印度)会算出 00:30 而断言仍然通过或仍然失败,都是假信号。
    for (const [label, d] of [['起点', p.start], ['终点', p.end]] as const) {
      const w = wall(d, off);
      assert.equal(w.getUTCDay(), 1, `${name}:窗口${label}必须是租户钟的周一`);
      assert.equal(w.getUTCHours() * 60 + w.getUTCMinutes(), 0, `${name}:窗口${label}必须是 00:00`);
      assert.equal(w.getUTCSeconds() + w.getUTCMilliseconds(), 0, `${name}:窗口${label}必须清零到毫秒`);
    }
    assert.equal(p.end.getTime() - p.start.getTime(), 7 * 86_400_000, `${name}:窗口长度必须是 7 天`);
    assert.ok(p.end.getTime() <= now.getTime(), `${name}:窗口不得含未结束的今天`);
    assert.equal(
      p.key,
      `W:${tenantDayKey(p.start, off)}~${tenantDayKey(new Date(p.end.getTime() - 86_400_000), off)}`,
      `${name}:键 = W:{周一}~{周日}`,
    );
  }
});

test('WEEKLY 资金不变量:连续 60 天逐天结算,任一日历日只被一个已结算窗口覆盖', () => {
  // 这是整条链真正要保住的东西。旧实现下同一天会落进 7 个不同窗口 → 被返 7 次。
  for (const { off, name } of TZS) {
    const covers = new Map<string, number>(); // 日历日 → 被多少个不同的已结算窗口覆盖
    const seen = new Set<string>();
    for (let i = 0; i < 60; i++) {
      const p = previousPeriodTz('WEEKLY', new Date(at('2026-06-01T12:00:00Z').getTime() + i * 86_400_000), off);
      if (seen.has(p.key)) continue; // 同一窗口重复结算靠 sourceRef 幂等,不算新覆盖
      seen.add(p.key);
      for (let d = p.start.getTime(); d < p.end.getTime(); d += 86_400_000) {
        const k = tenantDayKey(new Date(d), off);
        covers.set(k, (covers.get(k) ?? 0) + 1);
      }
    }
    const over = [...covers.entries()].filter(([, n]) => n > 1);
    assert.deepEqual(over, [], `${name}:这些日历日被多个窗口覆盖 = 会被重复返现:${JSON.stringify(over)}`);
    assert.ok(seen.size >= 8, `${name}:60 天里应产出约 8 个周期,实际 ${seen.size}(太少说明窗口没在推进)`);
  }
});

test('WEEKLY:相邻周期首尾相接,既不重叠也不留空洞', () => {
  for (const { off, name } of TZS) {
    const a = previousPeriodTz('WEEKLY', at('2026-07-15T12:00:00Z'), off);
    const b = previousPeriodTz('WEEKLY', at('2026-07-22T12:00:00Z'), off); // 下一周
    assert.notEqual(a.key, b.key, `${name}:跨周必须换键`);
    assert.equal(a.end.getTime(), b.start.getTime(), `${name}:相邻周期必须首尾相接(无重叠、无空洞)`);
  }
});

test('DAILY:键锚在昨天、当日恒定、跨日推进', () => {
  // 用北京钟表述:07-23 00:30 与 23:30 是同一天 → 同一个键。
  const morning = previousPeriodTz('DAILY', at('2026-07-22T16:30:00Z'), 480); // 北京 07-23 00:30
  const night = previousPeriodTz('DAILY', at('2026-07-23T15:30:00Z'), 480); // 北京 07-23 23:30
  assert.equal(morning.key, night.key, '同一天内 DAILY 键必须恒定');
  assert.equal(morning.key, 'D:2026-07-22', 'DAILY 键 = 昨天');
  assert.equal(morning.end.getTime() - morning.start.getTime(), 86_400_000, '窗口 1 天');
  assert.equal(previousPeriodTz('DAILY', at('2026-07-23T16:30:00Z'), 480).key, 'D:2026-07-23', '跨日必须推进');
});

test('DAILY 资金不变量:连续 30 天逐天结算,任一日历日只被一个窗口覆盖', () => {
  for (const { off, name } of TZS) {
    const seen = new Set<string>();
    const covers = new Map<string, number>();
    for (let i = 0; i < 30; i++) {
      const p = previousPeriodTz('DAILY', new Date(at('2026-06-01T12:00:00Z').getTime() + i * 86_400_000), off);
      if (seen.has(p.key)) continue;
      seen.add(p.key);
      const k = tenantDayKey(p.start, off);
      covers.set(k, (covers.get(k) ?? 0) + 1);
    }
    assert.deepEqual([...covers.entries()].filter(([, n]) => n > 1), [], `${name}:DAILY 不得重复覆盖`);
    assert.ok(seen.size >= 29, `${name}:30 天应产出约 30 个键,实际 ${seen.size}`);
  }
});

test('周首恒落在租户钟的周一 00:00(逐天扫一年 × 每个时区)', () => {
  for (const { off, name } of TZS) {
    for (let i = 0; i < 365; i++) {
      const p = previousPeriodTz('WEEKLY', new Date(at('2026-01-01T12:00:00Z').getTime() + i * 86_400_000), off);
      const w = wall(p.start, off);
      assert.equal(w.getUTCDay(), 1, `${name}:第 ${i} 天算出的周首不是周一`);
      assert.equal(w.getUTCHours() * 60 + w.getUTCMinutes(), 0, `${name}:周首必须是 00:00`);
    }
  }
});

test('未知 period 值按 WEEKLY 处理(与 sweep 的 `?? WEEKLY` 缺省一致)', () => {
  const now = at('2026-07-23T12:00:00Z');
  assert.equal(previousPeriodTz('BOGUS', now, 480).key, previousPeriodTz('WEEKLY', now, 480).key);
});

// ── ③ MONTHLY(2026-09-20,「累计净存款」人群)────────────────────────────────
//
// ⚠️ **这一组必须有正向断言,不能只靠上面那条「未知 period 按 WEEKLY 处理」。**
// 那条守的是 `BOGUS`,而 `MONTHLY` 在没加分支时**恰好也是未知**——于是
// 「只往 zod 枚举里加 MONTHLY、忘了加分支」这个形态下它仍然绿,
// 而表现是**月活动按上周结算、幂等键却写着月份**(零报错)。所以下面逐条正着钉。

test('MONTHLY:窗口是上一个完整自然月 [上月1日, 本月1日),键 `M:YYYY-MM`', () => {
  for (const { off, name } of TZS) {
    const p = previousPeriodTz('MONTHLY', at('2026-07-23T12:00:00Z'), off);
    assert.equal(p.key, `M:${tenantMonthKey(p.start, off)}`, `${name}:键格式必须是 M:YYYY-MM`);
    assert.equal(tenantDayKey(p.start, off).slice(8), '01', `${name}:窗口起点必须是某月 1 日`);
    assert.equal(tenantDayKey(p.end, off).slice(8), '01', `${name}:窗口终点必须是下个月 1 日(排他上界)`);
    assert.equal(tenantMonthKey(p.start, off), '2026-06', `${name}:7 月里结算的应该是 6 月`);
  }
});

test('MONTHLY **不是**按周算的(只加枚举不加分支时这条会红)', () => {
  for (const { off, name } of TZS) {
    const now = at('2026-07-23T12:00:00Z');
    const m = previousPeriodTz('MONTHLY', now, off);
    const w = previousPeriodTz('WEEKLY', now, off);
    assert.notEqual(m.key, w.key, `${name}:MONTHLY 落到了 WEEKLY —— 月活动会按上周结算,而键写着月份`);
    const days = (m.end.getTime() - m.start.getTime()) / 86_400_000;
    assert.ok(days >= 28 && days <= 31, `${name}:月窗口长度 ${days} 天,不像一个自然月`);
  }
});

test('MONTHLY:月内每一天算出的键与窗口完全相同(锚在日历边界,不锚「此刻」)', () => {
  for (const { off, name } of TZS) {
    // ⚠️ **基准点要取在月内,不能取在月初那几个小时** —— `2026-07-01T00:30Z` 对 UTC-5 的租户
    // 来说本地还是 6 月 30 日,上一个完整月是 5 月,与月内其余天不同(写这条时踩过)。
    // 这不是缺陷而是正确行为,所以基准直接取循环的第一天。
    const base = previousPeriodTz('MONTHLY', at('2026-07-02T12:00:00Z'), off);
    for (let i = 0; i < 28; i++) {
      const p = previousPeriodTz('MONTHLY', new Date(at('2026-07-02T12:00:00Z').getTime() + i * 86_400_000), off);
      assert.equal(p.key, base.key, `${name}:7 月第 ${i + 2} 天算出的键变了 —— 这正是 #219 的形态`);
      assert.equal(p.start.getTime(), base.start.getTime(), `${name}:窗口起点漂了`);
      assert.equal(p.end.getTime(), base.end.getTime(), `${name}:窗口终点漂了`);
    }
  }
});

test('MONTHLY 资金不变量:连续 400 天逐天结算,任一日历日只被一个已结算窗口覆盖', () => {
  // 跨 13 个月,**必须跨过 2 月**(28 天)与年界 —— 按「退 30 天」实现的话这里会露馅。
  for (const { off, name } of TZS) {
    const covers = new Map<string, number>();
    const seen = new Set<string>();
    for (let i = 0; i < 400; i++) {
      const p = previousPeriodTz('MONTHLY', new Date(at('2026-01-05T12:00:00Z').getTime() + i * 86_400_000), off);
      if (seen.has(p.key)) continue;
      seen.add(p.key);
      for (let d = p.start.getTime(); d < p.end.getTime(); d += 86_400_000) {
        const k = tenantDayKey(new Date(d), off);
        covers.set(k, (covers.get(k) ?? 0) + 1);
      }
    }
    const over = [...covers.entries()].filter(([, n]) => n > 1);
    assert.deepEqual(over, [], `${name}:这些日历日被多个月窗口覆盖 = 会被重复发放:${JSON.stringify(over)}`);
    assert.ok(seen.size >= 12, `${name}:400 天里应产出约 13 个月周期,实际 ${seen.size}`);
  }
});

test('MONTHLY:相邻月首尾相接,既不重叠也不留空洞(含 2 月与年界)', () => {
  for (const { off, name } of TZS) {
    for (const [a, b] of [
      ['2026-02-10T12:00:00Z', '2026-03-10T12:00:00Z'], // 结算 1 月 → 2 月(28 天)
      ['2026-03-10T12:00:00Z', '2026-04-10T12:00:00Z'], // 结算 2 月 → 3 月
      ['2026-01-10T12:00:00Z', '2026-02-10T12:00:00Z'], // 跨年界:结算 2025-12 → 2026-01
    ] as const) {
      const p = previousPeriodTz('MONTHLY', at(a), off);
      const q = previousPeriodTz('MONTHLY', at(b), off);
      assert.notEqual(p.key, q.key, `${name}:跨月必须换键(${a} vs ${b})`);
      assert.equal(p.end.getTime(), q.start.getTime(), `${name}:相邻月必须首尾相接(${a} vs ${b})`);
    }
  }
});

// ── 反解:周期键 → 起止(2026-12-21,X17b · PRD `2026-12-21-promo-application-window.md` §5)──────────
// 申请制的「提交审批 / 审批执行」手里只有申请单上的 `periodKey`,要按「那一期的终点」判时间窗(PO Q3a = B),
// 就得从键反解起止。这里钉它是 `previousPeriodTz` 的逆:`previousPeriodTz → 键 → 反解` 必须逐毫秒得回同一段。
// 反解错一天的表现是「判错一期」:截止前最后一期被拒、或截止后那一期被放 —— 零报错,钱多发或少发。

/** 三种租户偏移(卡 §2-2:含正、零、负)+ 半小时偏移。 */
const INV_TZS = [480, 0, -300, 330];

test('反解往返 · DAILY:previousPeriodTz → 键 → periodBoundsOfKey 得回同一段(含跨月、跨年)', () => {
  // 每个时刻都选在「下一期的第一天」附近,于是被反解的那一期落在月末 / 年末。
  for (const iso of ['2026-12-21T10:00:00Z', '2027-01-01T05:00:00Z', '2026-03-01T12:00:00Z', '2028-03-01T03:00:00Z']) {
    for (const off of INV_TZS) {
      const p = previousPeriodTz('DAILY', at(iso), off);
      const b = periodBoundsOfKey(p.key, off);
      assert.deepEqual(b, { start: p.start, end: p.end }, `DAILY 反解不是逆(${iso} · ${off} · ${p.key})`);
    }
  }
});

test('反解往返 · WEEKLY:previousPeriodTz → 键 → periodBoundsOfKey 得回同一段(含跨月、跨年)', () => {
  // 2026-12-28 ~ 2027-01-03 跨年;2026-11-30 ~ 2026-12-06 跨月。
  for (const iso of ['2027-01-05T10:00:00Z', '2026-12-08T10:00:00Z', '2026-12-23T00:30:00Z']) {
    for (const off of INV_TZS) {
      const p = previousPeriodTz('WEEKLY', at(iso), off);
      const b = periodBoundsOfKey(p.key, off);
      assert.deepEqual(b, { start: p.start, end: p.end }, `WEEKLY 反解不是逆(${iso} · ${off} · ${p.key})`);
    }
  }
});

test('反解往返 · MONTHLY:previousPeriodTz → 键 → periodBoundsOfKey 得回同一段(含 2 月、跨年)', () => {
  for (const iso of ['2027-01-15T10:00:00Z', '2026-03-10T10:00:00Z', '2028-03-10T10:00:00Z', '2026-12-01T02:00:00Z']) {
    for (const off of INV_TZS) {
      const p = previousPeriodTz('MONTHLY', at(iso), off);
      const b = periodBoundsOfKey(p.key, off);
      assert.deepEqual(b, { start: p.start, end: p.end }, `MONTHLY 反解不是逆(${iso} · ${off} · ${p.key})`);
    }
  }
});

test('反解 · 与 previousPeriodTz 不同源的固定值(防「两边一起错、往返照样相等」)', () => {
  // 手算:UTC+8 的 2026-12-21(周一)00:00 = 2026-12-20T16:00Z。
  assert.deepEqual(periodBoundsOfKey('D:2026-12-21', 480),
    { start: at('2026-12-20T16:00:00.000Z'), end: at('2026-12-21T16:00:00.000Z') });
  assert.deepEqual(periodBoundsOfKey('W:2026-12-28~2027-01-03', 480),
    { start: at('2026-12-27T16:00:00.000Z'), end: at('2027-01-03T16:00:00.000Z') });
  assert.deepEqual(periodBoundsOfKey('W:2026-12-21~2026-12-27', -300),
    { start: at('2026-12-21T05:00:00.000Z'), end: at('2026-12-28T05:00:00.000Z') });
  assert.deepEqual(periodBoundsOfKey('M:2027-02', 0),
    { start: at('2027-02-01T00:00:00.000Z'), end: at('2027-03-01T00:00:00.000Z') });
  assert.deepEqual(periodBoundsOfKey('M:2028-02', 480),
    { start: at('2028-01-31T16:00:00.000Z'), end: at('2028-02-29T16:00:00.000Z') });
});

test('反解 · 认不出的键返回 null(调用方按「不在活动时间内」拒,fail-closed)', () => {
  for (const bad of [
    '', 'D:2026-2-1', 'D:2026-02-30', 'D:2026-13-01', 'X:2026-12-21',
    'W:2026-12-22~2026-12-28', // 不是周一
    'W:2026-12-21~2026-12-28', // 两端对不上
    'M:2026-13', 'M:2026-12-01', 'D:2026-12-21:extra',
  ]) {
    assert.equal(periodBoundsOfKey(bad, 480), null, `认不出的键「${bad}」被反解成了某一期 —— 应当 null(fail-closed)`);
  }
});

// ── ⑥ 本期起止 `currentPeriodTz`(X21b):玩家页「本期累计 / 预计返现」的窗口 ─────────────────────

test('本期 · 手算固定值:日 / 周 / 月 × +480 / 0 / −300(周一 00:00 整、周日 23:59、月末、跨年)', () => {
  // [周期, 偏移, 此刻(UTC), 本期起(UTC), 本期止(UTC,排他), 键] —— 全部手算,不经被测函数。
  // 2026-08-10 是周一;2025-12-29 是周一。
  const rows: Array<[string, number, string, string, string, string]> = [
    // 周一 00:00:00.000 整 = 新一周的第一刻
    ['WEEKLY', 480, '2026-08-09T16:00:00.000Z', '2026-08-09T16:00:00.000Z', '2026-08-16T16:00:00.000Z', 'W:2026-08-10~2026-08-16'],
    ['WEEKLY', 0, '2026-08-10T00:00:00.000Z', '2026-08-10T00:00:00.000Z', '2026-08-17T00:00:00.000Z', 'W:2026-08-10~2026-08-16'],
    ['WEEKLY', -300, '2026-08-10T05:00:00.000Z', '2026-08-10T05:00:00.000Z', '2026-08-17T05:00:00.000Z', 'W:2026-08-10~2026-08-16'],
    // 周日 23:59:59.999 = 本周的最后一刻(还不是下一周)
    ['WEEKLY', 480, '2026-08-16T15:59:59.999Z', '2026-08-09T16:00:00.000Z', '2026-08-16T16:00:00.000Z', 'W:2026-08-10~2026-08-16'],
    ['WEEKLY', 0, '2026-08-16T23:59:59.999Z', '2026-08-10T00:00:00.000Z', '2026-08-17T00:00:00.000Z', 'W:2026-08-10~2026-08-16'],
    ['WEEKLY', -300, '2026-08-17T04:59:59.999Z', '2026-08-10T05:00:00.000Z', '2026-08-17T05:00:00.000Z', 'W:2026-08-10~2026-08-16'],
    // 跨年的那一周
    ['WEEKLY', 480, '2026-01-01T00:00:00.000Z', '2025-12-28T16:00:00.000Z', '2026-01-04T16:00:00.000Z', 'W:2025-12-29~2026-01-04'],
    // 日:同一时刻在三个时区分属两天
    ['DAILY', 480, '2025-12-31T17:00:00.000Z', '2025-12-31T16:00:00.000Z', '2026-01-01T16:00:00.000Z', 'D:2026-01-01'],
    ['DAILY', 0, '2025-12-31T17:00:00.000Z', '2025-12-31T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'D:2025-12-31'],
    ['DAILY', -300, '2026-01-01T04:59:59.999Z', '2025-12-31T05:00:00.000Z', '2026-01-01T05:00:00.000Z', 'D:2025-12-31'],
    // 月:月末最后一刻、2 月(28 天)、12 月跨年
    ['MONTHLY', 480, '2026-01-31T15:59:59.999Z', '2025-12-31T16:00:00.000Z', '2026-01-31T16:00:00.000Z', 'M:2026-01'],
    ['MONTHLY', 0, '2026-02-28T23:59:59.999Z', '2026-02-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z', 'M:2026-02'],
    ['MONTHLY', -300, '2026-01-01T04:59:59.999Z', '2025-12-01T05:00:00.000Z', '2026-01-01T05:00:00.000Z', 'M:2025-12'],
    ['MONTHLY', 480, '2025-12-31T16:00:00.000Z', '2025-12-31T16:00:00.000Z', '2026-01-31T16:00:00.000Z', 'M:2026-01'],
  ];
  for (const [period, off, now, start, end, key] of rows) {
    const p = currentPeriodTz(period, at(now), off);
    assert.deepEqual([p.start.toISOString(), p.end.toISOString(), p.key], [start, end, key], `${period} off=${off} now=${now}`);
  }
});

test('本期 · 与 previousPeriodTz 互证:到了下一期再取「上一期」,逐字相等(含期初 / 期末那一毫秒,扫 420 天)', () => {
  for (const period of ['DAILY', 'WEEKLY', 'MONTHLY']) {
    for (const off of [480, 0, -300]) {
      for (let i = 0; i < 420; i++) {
        const now = new Date(Date.parse('2025-11-20T03:17:00.000Z') + i * 86_400_000);
        const cur = currentPeriodTz(period, now, off);
        assert.ok(cur.start <= now && now < cur.end, `${period} off=${off} ${now.toISOString()} 不在它自己的本期里`);
        // 下一期的第一刻、与最后一刻,取到的「上一期」都必须是刚才那个「本期」
        const next = currentPeriodTz(period, cur.end, off);
        for (const later of [cur.end, new Date(next.end.getTime() - 1)]) {
          assert.deepEqual(previousPeriodTz(period, later, off), cur, `${period} off=${off} ${now.toISOString()}:本期与将来结算的那一期不是同一段`);
        }
        // 本期内任何时刻(首 / 末毫秒)算出来都是同一期
        assert.deepEqual(currentPeriodTz(period, cur.start, off), cur);
        assert.deepEqual(currentPeriodTz(period, new Date(cur.end.getTime() - 1), off), cur);
      }
    }
  }
});
