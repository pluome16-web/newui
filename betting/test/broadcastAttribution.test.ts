import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ATTRIBUTION_WINDOW_MS, ATTRIBUTION_WINDOW_DAYS, ATTRIBUTION_WINDOW_SQL,
  batchWindow, inWindow, readerWindow, batchStatus, ratio,
  NOT_CAUSAL_NOTE, READER_BIAS_NOTE,
} from '../src/lib/broadcastAttribution';

// 群发归因的口径守卫。
//
// 这里每条断言守的都不是"能不能跑",而是"算出来的东西是不是那个意思" ——
// 这个功能零写入零账本,唯一的风险就是**数字看着正常但含义不对**,而那种错不报警。

const AT = new Date('2026-08-02T10:00:00.000Z'); // 批次发出时刻

// ── 窗口边界:两侧都要有用例 ──────────────────────────────────────────────
test('窗口是「批次时刻 +7 天」,左开右闭', () => {
  const w = batchWindow(AT);
  assert.equal(w.from.toISOString(), '2026-08-02T10:00:00.000Z');
  assert.equal(w.to.toISOString(), '2026-08-09T10:00:00.000Z');
  assert.equal(w.to.getTime() - w.from.getTime(), ATTRIBUTION_WINDOW_MS);
});

test('**边界两侧各有用例**:第 7 天整点算,再晚 1 毫秒不算', () => {
  const w = batchWindow(AT);
  assert.equal(inWindow(new Date('2026-08-09T10:00:00.000Z'), w), true, '第 7 天整点应该算');
  assert.equal(inWindow(new Date('2026-08-09T10:00:00.001Z'), w), false, '晚 1 毫秒就不该算');
});

test('批次发出的那一瞬间不算(左开)—— 那时信还没送到', () => {
  const w = batchWindow(AT);
  assert.equal(inWindow(AT, w), false);
  assert.equal(inWindow(new Date(AT.getTime() + 1), w), true);
});

test('窗口之前发生的事一律不算', () => {
  const w = batchWindow(AT);
  assert.equal(inWindow(new Date('2026-08-02T09:59:59.999Z'), w), false);
});

// ── 已读者档:左端是各自的已读时刻(第二轮审查查出的口径缺失)──────────────
test('已读者档的左端是**该人的已读时刻**,不是批次时刻', () => {
  const readAt = new Date('2026-08-04T08:00:00.000Z');
  const w = readerWindow(AT, readAt);
  assert.equal(w.from.toISOString(), readAt.toISOString(), '左端必须是已读时刻');
  assert.equal(w.to.toISOString(), '2026-08-09T10:00:00.000Z', '右端仍是批次窗右端');
});

test('**反向用例**:先充值、后读消息 —— 那笔充值不算已读者带来的', () => {
  const readAt = new Date('2026-08-04T08:00:00.000Z');
  const w = readerWindow(AT, readAt);
  const paidBeforeReading = new Date('2026-08-03T20:00:00.000Z'); // 读之前就充了
  assert.equal(inWindow(paidBeforeReading, w), false,
    '读消息之前的充值被算成"消息带来的" —— 这正是要防的那个自欺');
  const paidAfterReading = new Date('2026-08-04T09:00:00.000Z');
  assert.equal(inWindow(paidAfterReading, w), true);
});

test('读得晚不会延长窗口右端(否则晚读的人有更长的归因期,不可比)', () => {
  const lateRead = new Date('2026-08-08T23:00:00.000Z');
  const w = readerWindow(AT, lateRead);
  assert.equal(w.to.toISOString(), '2026-08-09T10:00:00.000Z');
  assert.equal(inWindow(new Date('2026-08-09T11:00:00.000Z'), w), false);
});

// ── 已读窗与充值窗必须同宽(第三轮审查查出的不一致)────────────────────────
test('已读与充值共用同一个窗口常量 —— 否则两个指标永远不会同时稳定', () => {
  // 第三轮实测的问题:充值有 7 天窗、已读没窗 → 一批标着「已结束」,已读率明天还在涨。
  // 只要它们共用这一个常量,「已结束」就是一句真话。
  const w = batchWindow(AT);
  const rw = readerWindow(AT, new Date(AT.getTime() + 1000));
  assert.equal(w.to.getTime(), rw.to.getTime(), '两个窗口的右端必须相同');
});

// ── 状态判定 ──────────────────────────────────────────────────────────────
test('未满 7 天 = 统计中,且给出剩余天数', () => {
  const s = batchStatus(AT, new Date('2026-08-04T10:00:00.000Z')); // 过了 2 天
  assert.equal(s.phase, 'collecting');
  assert.equal(s.daysLeft, 5);
});

test('满 7 天 = 已结束,剩余 0', () => {
  assert.deepEqual(batchStatus(AT, new Date('2026-08-09T10:00:00.000Z')), { phase: 'closed', daysLeft: 0 });
  assert.deepEqual(batchStatus(AT, new Date('2026-09-01T00:00:00.000Z')), { phase: 'closed', daysLeft: 0 });
});

test('还差几小时到期时,剩余天数至少显示 1(不显示 0 天却仍在统计中)', () => {
  const s = batchStatus(AT, new Date('2026-08-09T06:00:00.000Z')); // 还差 4 小时
  assert.equal(s.phase, 'collecting');
  assert.equal(s.daysLeft, 1, '显示"还剩 0 天"但状态是统计中,自相矛盾');
});

// ── 比率:分母为 0 与 0% 是两件事 ─────────────────────────────────────────
test('**分母为 0 返回 null,不是 0** —— 「没人读」和「一个人都没圈到」是两回事', () => {
  assert.equal(ratio(0, 0), null, '返回 0 会让运营对着一个不存在的问题排查');
  assert.equal(ratio(5, 0), null);
  assert.equal(ratio(0, 10), 0, '圈了 10 人没人读,这才是真的 0%');
  assert.equal(ratio(3, 10), 0.3);
});

test('分母非法(负数/NaN)也返回 null,不返回 NaN', () => {
  assert.equal(ratio(1, -1), null);
  assert.equal(ratio(1, NaN), null);
  // NaN 渲染出来是「NaN%」,比空白更让人困惑
  assert.notEqual(ratio(1, NaN), NaN);
});

// ── SQL 与 JS 的窗口必须同源 ─────────────────────────────────────────────
test('SQL 的 interval 与 JS 的毫秒数从同一个天数派生 —— 手写第二份必然漂', () => {
  // 两处不一致的表现:界面说「已结束」而 SQL 还在往里算(或反过来),
  // **没有任何东西会报错**,只是数字对不上。所以只许有一个天数常量。
  assert.equal(ATTRIBUTION_WINDOW_SQL, `${ATTRIBUTION_WINDOW_DAYS} days`);
  assert.equal(ATTRIBUTION_WINDOW_MS, ATTRIBUTION_WINDOW_DAYS * 86_400_000);
  // 反向:如果有人把 SQL 改成写死的 '7 days' 而天数常量改了,这条会红
  assert.match(ATTRIBUTION_WINDOW_SQL, /^\d+ days$/);
});

// ── 界面必须出现的两句限制 ────────────────────────────────────────────────
test('「不是因果」与「已读者偏差」两句说明存在且说清了原因', () => {
  // 这两句不是免责声明,是防止误读:一个看起来像因果的数字会让人据此加大群发力度。
  assert.match(NOT_CAUSAL_NOTE, /没有对照组/);
  assert.match(NOT_CAUSAL_NOTE, /不是「群发带来了什么」/);
  assert.match(READER_BIAS_NOTE, /不是随机对照/);
  assert.match(READER_BIAS_NOTE, /本来就更活跃/);
});
