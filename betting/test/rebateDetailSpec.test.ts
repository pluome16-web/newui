import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  stripGroupMode, rebateDayOf, groupRebateByDay, completeRebateDays,
  encodeRebateCursor, decodeRebateCursor, rebateWindowLower,
  REBATE_WINDOW_DAYS, type RebateDetailRow,
} from '../src/lib/rebateDetailSpec';

// 返水明细的取数与分组口径(PRD `docs/prd/2026-09-12-rebate-detail-page.md`)。
//
// 这里钉的不是"实现长什么样",是三条**看不见的承诺**:
//  ① 一笔返水只归一天,且**日结行归到它结算的那天**(不是到账那天);
//  ② 「当日 +$X」只在那一天的行全部在手时才渲染 —— 否则数字会随下滑往上跳;
//  ③ 游标解不出来一律回落第一批 —— 既不许 500,也不许当成"到底了"(那是静默少半年历史)。
//
// ⚠️ **日期全部钉死,不从 `Date.now()` 派生**(纪律:夹具里凡是派生出两个互相有约束的
// 日期 —— 这里正有「到账比归属日晚 3 天」这种关系 —— 月末跑必红)。
const TZ = 480; // UTC+8

const rt = (at: string, rebateCents = '250', id = 'x'): RebateDetailRow => ({
  at, dateKey: null, groupKey: `rt:crash`, groupName: 'crash', gameName: 'crash', mode: 'realtime',
  rateBps: 500, turnoverCents: '500', rebateCents, chipName: id,
});
const dy = (dateKey: string, at: string, rebateCents = '900'): RebateDetailRow => ({
  at, dateKey, groupKey: 'dy:slots', groupName: '老虎机', mode: 'daily',
  rateBps: 300, turnoverCents: '30000', rebateCents,
});

// ── ① 剥前缀:一份实现 ───────────────────────────────────────────────────────

test('剥 rt: / dy: 前缀,没有前缀的老分组键原样返回', () => {
  assert.equal(stripGroupMode('rt:crash'), 'crash');
  assert.equal(stripGroupMode('dy:slots'), 'slots');
  assert.equal(stripGroupMode('legacy_group'), 'legacy_group');
  // 前缀只剥开头那一处 —— 键里再出现 `rt:` 不许被吃掉
  assert.equal(stripGroupMode('rt:a-rt:b'), 'a-rt:b');
});

// ── ② 归属日:两种行两个来源 ─────────────────────────────────────────────────

test('实时行按到账时刻的**站点日期**归(不是 UTC 日)', () => {
  // 23:19 北京时间 = 15:19Z 同一天
  assert.equal(rebateDayOf(rt('2026-07-30T15:19:00.000Z'), TZ), '2026-07-30');
  // 00:30 北京时间 = 前一天 16:30Z —— 按 UTC 算会归到 07-30,那就整条曲线左移
  assert.equal(rebateDayOf(rt('2026-07-30T16:30:00.000Z'), TZ), '2026-07-31');
});

test('日结行按**它结算的那一天**归,不按到账时刻', () => {
  // 07-29 的日结,07-31 00:10(北京)才到账
  assert.equal(rebateDayOf(dy('2026-07-29', '2026-07-30T16:10:00.000Z'), TZ), '2026-07-29');
});

test('日结行缺 dateKey(老事件)时回落到到账时刻 —— 不许算出 undefined 那一天', () => {
  const legacy: RebateDetailRow = { ...dy('2026-07-29', '2026-07-30T16:10:00.000Z'), dateKey: null };
  assert.equal(rebateDayOf(legacy, TZ), '2026-07-31');
});

// ── ③ 分组:日结行不许夹在第二天的实时行中间 ─────────────────────────────────

test('先按归属日排、再按时刻排;日结行落到自己那一天而不是第二天', () => {
  const days = groupRebateByDay([
    rt('2026-07-31T02:00:00.000Z'),                       // 07-31 10:00
    dy('2026-07-29', '2026-07-30T16:10:00.000Z'),         // 归 07-29(到账 07-31 00:10)
    rt('2026-07-31T01:00:00.000Z'),                       // 07-31 09:00
    rt('2026-07-29T05:00:00.000Z'),                       // 07-29 13:00
  ], TZ);
  assert.deepEqual(days.map((d) => d.day), ['2026-07-31', '2026-07-29']);
  // 只按时刻排的话,那个日结行(到账 07-31 00:10)会排进 07-31 这一组
  assert.equal(days[0].rows.length, 2, '07-31 那天多了/少了行 —— 日结行被归错天');
  assert.equal(days[1].rows.length, 2);
  // 天内按时刻降序
  assert.deepEqual(days[0].rows.map((r) => r.at), ['2026-07-31T02:00:00.000Z', '2026-07-31T01:00:00.000Z']);
  // 07-29 这天:日结行到账时刻更晚,排在前
  assert.equal(days[1].rows[0].mode, 'daily');
});

test('当日汇总 = 这一天所有行求和(BigInt,不许走 number)', () => {
  const days = groupRebateByDay([
    rt('2026-07-30T15:19:00.000Z', '250'),
    rt('2026-07-30T15:20:00.000Z', '250'),
    dy('2026-07-30', '2026-07-31T16:05:00.000Z', '9007199254740993'), // > Number.MAX_SAFE_INTEGER
  ], TZ);
  const d = days.find((x) => x.day === '2026-07-30');
  assert.ok(d);
  assert.equal(d.totalCents, 9007199254741493n, '汇总掉精度了 —— 金额禁用浮点');
});

// ── ③′ 权威合计:最新那一天的数字不许是「已加载行之和」(2026-09-12,PO 定)──────
// 背景:无限滚动那一页的最新那一天永远只加载了一部分(`completeRebateDays` 的例外分支)。
// 只按已加载行求和的话,**玩家第一眼看到的今日返水偏小** —— 实测一天 200 笔的账号
// 显示 $100 而真值 $500,而他看一眼就关掉了,不会滑到底。
// 现在服务端按**同一张事件表、同一套归属日规则**算那一整天的真值传进来。

test('给了权威合计的那一天用它,没给的天照旧求和', () => {
  const rows = [
    rt('2026-07-30T15:19:00.000Z', '250'),      // 07-30 已加载 1 笔 = $2.50
    rt('2026-07-29T15:00:00.000Z', '180'),      // 07-29 已加载 1 笔 = $1.80
  ];
  const days = groupRebateByDay(rows, TZ, { '2026-07-30': '50000' });
  assert.equal(days.find((d) => d.day === '2026-07-30')?.totalCents, 50000n,
    '最新那天没用服务端给的真值 —— 玩家第一眼看到的今日返水会偏小');
  assert.equal(days.find((d) => d.day === '2026-07-29')?.totalCents, 180n,
    '没给权威值的那天被改动了 —— 它本来就完整,求和才是对的');
});

test('权威合计是 0 的那一天显示 0(整天返水被冲正掉就是这个形状)', () => {
  // ⚠️ 这条**证明不了**实现用的是 `in` 而不是真值判断:值类型是 string,
  // 而 `'0'` 在 JS 里是 truthy,两种写法在这里逐位等价(证伪当场发现)。
  // 它钉住的只是「0 不会被抹成求和」这个结果。实现那一行的注释写明了为什么仍用 `in`。
  const rows = [rt('2026-07-30T15:19:00.000Z', '250')];
  const days = groupRebateByDay(rows, TZ, { '2026-07-30': '0' });
  assert.equal(days[0].totalCents, 0n);
});

test('不传 dayTotals 时行为与改动前逐位相同(老调用点不受影响)', () => {
  const rows = [rt('2026-07-30T15:19:00.000Z', '250'), rt('2026-07-30T15:20:00.000Z', '250')];
  assert.equal(groupRebateByDay(rows, TZ)[0].totalCents, 500n);
  assert.equal(groupRebateByDay(rows, TZ, {})[0].totalCents, 500n, '传空表也不该改变行为');
});

test('权威合计走 BigInt —— 大额不许掉精度', () => {
  const days = groupRebateByDay([rt('2026-07-30T15:19:00.000Z', '250')], TZ,
    { '2026-07-30': '9007199254740993' });
  assert.equal(days[0].totalCents, 9007199254740993n);
});

// ── ④ 完整的天:本单最承重的一条 ─────────────────────────────────────────────

const FEED: RebateDetailRow[] = [
  rt('2026-07-30T15:19:00.000Z'),                 // 归 07-30
  rt('2026-07-29T15:00:00.000Z'),                 // 归 07-29 ← 最早的到账时刻
  dy('2026-07-28', '2026-07-29T16:10:00.000Z'),   // 归 07-28(到账 07-29 之后)
];

test('还有更多时:最早那一天(以及更早)不渲染 —— 它的「当日 +$X」还会长', () => {
  const kept = completeRebateDays(groupRebateByDay(FEED, TZ), { hasMore: true, tzOffsetMin: TZ });
  assert.deepEqual(kept.map((d) => d.day), ['2026-07-30'],
    '边界算错了:07-29 手上只有一部分行,07-28 那天更是可能还有更早的行没取到');
});

test('到底了(hasMore=false):全部渲染,一天都不许吞', () => {
  const kept = completeRebateDays(groupRebateByDay(FEED, TZ), { hasMore: false, tzOffsetMin: TZ });
  assert.deepEqual(kept.map((d) => d.day), ['2026-07-30', '2026-07-29', '2026-07-28']);
});

test('一批行全落在同一天时,照样渲染最新那一天 —— 否则首屏是空的', () => {
  const sameDay = [rt('2026-07-30T15:19:00.000Z'), rt('2026-07-30T15:20:00.000Z')];
  const kept = completeRebateDays(groupRebateByDay(sameDay, TZ), { hasMore: true, tzOffsetMin: TZ });
  assert.deepEqual(kept.map((d) => d.day), ['2026-07-30'], '重度玩家(单天条数超过一批)会看到空白首屏');
});

test('**补结的日结行**(到账比归属日晚 3 天)归到它那一天,且在滑到那天之前不渲染', () => {
  // 调度停摆后恢复:07-20 的日结在 07-23 才结出来
  const late = dy('2026-07-20', '2026-07-23T16:10:00.000Z');
  const rows = [rt('2026-07-30T15:19:00.000Z'), rt('2026-07-29T15:00:00.000Z'), late];
  const days = groupRebateByDay(rows, TZ);
  assert.ok(days.some((d) => d.day === '2026-07-20'), '补结的日结行没归到它结算的那一天');
  // 它已经在内存里(到账时刻晚,所以先被取到),但 **07-20 那天的其余行还没取到** → 那一天先不渲染。
  // 而它把"最早已加载的到账时刻"一路拉到 07-23,于是 07-24 往后的天**全都**成了完整的 ——
  // 这是对的:那些天的行 occurredAt 都晚于 07-23,不可能还有没取到的。
  const kept = completeRebateDays(days, { hasMore: true, tzOffsetMin: TZ });
  assert.ok(!kept.some((d) => d.day === '2026-07-20'), '补结行那一天被提前渲染了 —— 滑下去时它会插进新行');
  assert.deepEqual(kept.map((d) => d.day), ['2026-07-30', '2026-07-29']);
  // 取完之后它才出现,且仍在自己那一天
  assert.deepEqual(
    completeRebateDays(days, { hasMore: false, tzOffsetMin: TZ }).map((d) => d.day),
    ['2026-07-30', '2026-07-29', '2026-07-20'],
  );
});

test('空输入不炸,也不凭空造出一天', () => {
  assert.deepEqual(completeRebateDays(groupRebateByDay([], TZ), { hasMore: true, tzOffsetMin: TZ }), []);
});

// ── ⑤ 游标:解不出来一律回落第一批 ───────────────────────────────────────────

test('游标往返(带 id 与纯时刻两种)', () => {
  const c = { at: '2026-07-30T15:19:00.000Z', id: 'clx1a2b3c4d5e6f7g8h9' };
  assert.deepEqual(decodeRebateCursor(encodeRebateCursor(c)), c);
  // **纯时刻游标**:筛选态挪窗口时用它 —— 语义是「严格早于这一刻」。
  // 带 id 的话就得说"哪个 id 之前",而下界那一刻的行这一批压根没取过,
  // 写成 `gte` + 带 id 会把下界那一刻的行取两遍(实现里那一句是 `gt`)。
  const only = { at: '2026-07-30T15:19:00.000Z', id: null };
  assert.equal(encodeRebateCursor(only), '2026-07-30T15:19:00.000Z');
  assert.deepEqual(decodeRebateCursor(encodeRebateCursor(only)), only);
});

test('**解不出来返回 null**(= 当没传、回落第一批)—— 既不许抛,也不许当成"到底了"', () => {
  for (const bad of [
    undefined, null, '', '乱码', 'no-underscore',          // 无下划线但也不是合法时刻
    '_onlyid',                                  // 缺时刻
    '2026-07-30T15:19:00.000Z_',                // 缺 id
    'not-a-date_clx1',                          // 时刻解不出来
    '2026-07-30T15:19:00.000Z_bad id',          // id 里有空格
    '2026-07-30T15:19:00.000Z_a_b',             // 下划线是分隔符,不许再进 id
    `2026-07-30T15:19:00.000Z_${'x'.repeat(65)}`, // id 超长
  ]) {
    assert.equal(decodeRebateCursor(bad as string | null | undefined), null, `这个值没被挡住: ${String(bad)}`);
  }
});

test('时刻一律规整成 ISO —— 同一个时刻的两种写法要给出同一个游标', () => {
  const a = decodeRebateCursor('2026-07-30T15:19:00.000Z_abc');
  const b = decodeRebateCursor('2026-07-30T23:19:00.000+08:00_abc');
  assert.deepEqual(a, b);
});

// ── ⑥ 时间窗 ────────────────────────────────────────────────────────────────

test('窗口下界 = 上界往回 30 天', () => {
  const lower = rebateWindowLower(new Date('2026-07-30T15:19:00.000Z'));
  assert.equal(lower.toISOString(), '2026-06-30T15:19:00.000Z');
  assert.equal(REBATE_WINDOW_DAYS, 30);
});

// ── ⑦ 不变量:「只有最新那一天可能不完整」──────────────────────────────────────
// 这条是**服务端只算一天权威合计**的依据。改 `completeRebateDays` 的人要先看这里:
// 它若开始返回多个不完整的天,那一天的权威值就不够了,别的天会退回"已加载行之和"
// (而那正是本次要修掉的形态)。

test('非例外路径:渲染出来的每一天都完整(> 最早已加载行的站点日)', () => {
  const rows = [
    rt('2026-07-30T15:19:00.000Z'),
    rt('2026-07-29T15:00:00.000Z'),
    dy('2026-07-28', '2026-07-29T16:10:00.000Z'),
  ];
  const days = groupRebateByDay(rows, TZ);
  const kept = completeRebateDays(days, { hasMore: true, tzOffsetMin: TZ });
  // 最早已加载行的站点日
  let earliest: string | null = null;
  for (const d of days) for (const r of d.rows) if (earliest === null || r.at < earliest) earliest = r.at;
  const dMin = rebateDayOf({ at: earliest as string, dateKey: null, mode: 'realtime' }, TZ);
  for (const d of kept) {
    assert.ok(d.day > dMin, `${d.day} 不完整却被渲染了 —— 它的合计会是"已加载行之和"`);
  }
});

test('例外路径:恰好只返回最新那一天(服务端因此只需算它)', () => {
  // ⚠️ **夹具必须让例外路径下的 `days` 有多天**,否则 `[days[0]]` 与 `[...days]` 是
  // 同一个东西,这条用例区分不出来(第一版就是这样,证伪时全绿 —— 纪律 ②⁶:
  // 走到那一行不够,初始状态还要能让它显出差异)。
  // 构造:两条**补结**的日结行,归属日是 07-25 / 07-20,而到账都在 07-30 ——
  // 于是最早已加载时刻落在 07-30,两天都 ≤ 它,例外分支被触发,而 days 有两项。
  const rows = [
    dy('2026-07-25', '2026-07-30T03:00:00.000Z'),
    dy('2026-07-20', '2026-07-30T02:00:00.000Z'),
  ];
  const days = groupRebateByDay(rows, TZ);
  assert.equal(days.length, 2, '夹具没造出多天 —— 这条用例会失去区分能力');
  const kept = completeRebateDays(days, { hasMore: true, tzOffsetMin: TZ });
  assert.equal(kept.length, 1, '例外路径返回了不止一天 —— 服务端只算一天就不够了');
  assert.equal(kept[0].day, days[0].day, '例外路径返回的不是最新那一天');
});
