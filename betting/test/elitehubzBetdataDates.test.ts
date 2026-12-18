import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseEhDate, ehBetdataWindow } from '../src/lib/elitehubzBetdataSpec';
import { mapEhRounds } from '../src/lib/elitehubzOrders';
import { DEGRADED_OF } from '../src/lib/cronDegraded';
import { regionFrom } from './sliceAt';

// 战役「三方游戏修复」T02 · 裁决 D-259 · 契约对照 K-06(请求时间窗)/ K-07(返回日期解析)。
// 对方文档 EliteHubz Merchant Integration Document v1.20.2(不入库):请求格式第 2664-2665 行,
// 请求示例第 2726 行,返回示例第 2747 / 2757 行。**日期串一律按文档原样喂**,不喂我方自己想的形状。

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const code = (src: string) => src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
const iso = (d: Date | null) => (d ? d.toISOString() : null);

// ── ① K-07 解析:文档原样的日期串 ─────────────────────────────────────────────

test('① 文档返回示例原样:22/8/2025 4:24:55 PM +00:00 → 2025-08-22 16:24:55Z', () => {
  assert.equal(iso(parseEhDate('22/8/2025 4:24:55 PM +00:00')), '2025-08-22T16:24:55.000Z',
    '日 > 12 解析失败 —— 这一局会被当成认不出而丢掉(原来 new Date 就是这样)');
});
test('① 5/8/2025 是 8 月 5 日,不是 5 月 8 日(日/月/年)', () => {
  assert.equal(iso(parseEhDate('5/8/2025 4:24:55 PM +00:00')), '2025-08-05T16:24:55.000Z',
    '月日对调 —— 这一局会被静默归到 5 月 8 日');
});
test('① 12 小时制边界:12 AM = 0 点、12 PM = 12 点、1 AM / 11 PM', () => {
  assert.equal(iso(parseEhDate('5/8/2025 12:00:00 AM +00:00')), '2025-08-05T00:00:00.000Z');
  assert.equal(iso(parseEhDate('5/8/2025 12:30:00 PM +00:00')), '2025-08-05T12:30:00.000Z');
  assert.equal(iso(parseEhDate('5/8/2025 1:00:00 AM +00:00')), '2025-08-05T01:00:00.000Z');
  assert.equal(iso(parseEhDate('5/8/2025 11:59:59 PM +00:00')), '2025-08-05T23:59:59.000Z');
});
test('① 带非零时区的日/月/年换算到 UTC(跨日)', () => {
  assert.equal(iso(parseEhDate('1/9/2025 3:00:00 AM +08:00')), '2025-08-31T19:00:00.000Z');
});
test('① ISO 照样认:Z / +00:00 / 带毫秒 / 纯日期(文档请求示例的写法)', () => {
  assert.equal(iso(parseEhDate('2025-08-21T00:00:00Z')), '2025-08-21T00:00:00.000Z');
  assert.equal(iso(parseEhDate('2025-07-29T23:50:43.675+00:00')), '2025-07-29T23:50:43.675Z');
  assert.equal(iso(parseEhDate('2025-07-29T23:50:43.675+08:00')), '2025-07-29T15:50:43.675Z');
  assert.equal(iso(parseEhDate('2025-08-22')), '2025-08-22T00:00:00.000Z');
});
test('① 认不出的返回 null,**不回退 new Date 去猜**(美式月/日、缺时区的 12 小时制、不存在的日期)', () => {
  for (const s of ['abc', '08/22/2025 4:24:55 PM +00:00', '22/8/2025 4:24:55 PM', '31/2/2025 1:00:00 AM +00:00',
    '22/8/2025 13:24:55 PM +00:00', '2025-13-01T00:00:00Z', '22-8-2025 4:24:55 PM +00:00']) {
    assert.equal(parseEhDate(s), null, `「${s}」应当认不出`);
  }
  assert.equal(parseEhDate(''), null);
  assert.equal(parseEhDate(undefined), null);
});

// ── ② K-07 接线:映射用它,认不出计数 ─────────────────────────────────────────

test('② 映射层按文档原样日期归日(betTime / settleTime 都是 8 月 22 日)', () => {
  const m = mapEhRounds([{
    GameRoundId: 'doc1', PlayerCode: 'p', Status: 'Complete', Bet: '3', Win: '0',
    Date: '22/8/2025 4:24:55 PM +00:00', SettleDate: '22/8/2025 4:24:55 PM +00:00',
  }]);
  assert.equal(m.rounds.length, 1, '文档原样那一局被丢了');
  assert.equal(iso(m.rounds[0].settleTime), '2025-08-22T16:24:55.000Z');
  assert.equal(iso(m.rounds[0].betTime), '2025-08-22T16:24:55.000Z');
  assert.equal(m.unparsedDates, 0, '认得出的日期被计成了认不出 —— 正常的一轮会亮黄');
});
test('② 两个日期字段有一个认不出 → 计数(这一局照旧按认得出的那个归日)', () => {
  const m = mapEhRounds([
    { GameRoundId: 'a', PlayerCode: 'p', Bet: '1', Date: '22/8/2025 4:24:55 PM +00:00', SettleDate: 'not-a-date' },
    { GameRoundId: 'b', PlayerCode: 'p', Bet: '1', Date: '???', SettleDate: '???' },
    { GameRoundId: 'c', PlayerCode: 'p', Bet: '1', SettleDate: '2025-08-22T00:00:00Z' },
  ]);
  assert.equal(m.unparsedDates, 2, '有值但认不出的日期没有计数 —— 又回到静默丢弃');
  assert.equal(m.rounds.find((r) => r.orderId === 'a')?.settleTime, null);
});
test('② 接线:toDate 只走 parseEhDate,不再 new Date(任意串)', () => {
  const src = code(read('src/lib/elitehubzOrders.ts'));
  assert.match(src, /const toDate = \(v: unknown\): Date \| null => parseEhDate\(v\);/, '映射层没用双口径解析');
  assert.doesNotMatch(src, /new Date\(String\(v\)\)/, '按美式月/日猜的旧解析回来了');
  assert.match(src, /if \(unparsed\(r\.Date\) \|\| unparsed\(r\.SettleDate\)\) out\.unparsedDates\+\+;/, '认不出没计数');
  assert.match(src, /summary\.unparsedDates = mapped\.unparsedDates;/, '计数没进任务摘要 —— 判据永远读到 0');
});

// ── ③ K-07 黄灯:认不出 → 黄 · 为 0 → 不黄 ────────────────────────────────────

const eh = DEGRADED_OF['elitehubz-betdata-pull'];
test('③ 日期认不出 > 0 → EliteHubz 拉单那一行黄,说清是日期格式', () => {
  assert.match(eh({ ingest: { unparsedDates: 3 }, pruned: { deleted: 0 }, reconcile: { red: 0 } }) ?? '',
    /3 局的注单日期\(Date \/ SettleDate\)认不出格式/);
});
test('③ **正常的不许黄**:认不出数量为 0', () => {
  assert.equal(eh({ ingest: { unparsedDates: 0, nonTerminal: 5, days: ['2026-09-14'] }, pruned: { deleted: 0 }, reconcile: { red: 0 } }), null);
});

// ── ④ K-06 请求时间窗:只在一处拼 ──────────────────────────────────────────────

test('④ 一天的窗 = 当天 00:00:00.000+00:00 到次日 00:00:00.000+00:00(跨月 / 跨年)', () => {
  assert.deepEqual(ehBetdataWindow('2025-08-21', '2025-08-21'),
    { StartDate: '2025-08-21T00:00:00.000+00:00', EndDate: '2025-08-22T00:00:00.000+00:00' });
  assert.deepEqual(ehBetdataWindow('2026-02-28', '2026-02-28').EndDate, '2026-03-01T00:00:00.000+00:00');
  assert.deepEqual(ehBetdataWindow('2025-12-31', '2025-12-31').EndDate, '2026-01-01T00:00:00.000+00:00');
  assert.deepEqual(ehBetdataWindow('2025-08-21', '2025-08-22'),
    { StartDate: '2025-08-21T00:00:00.000+00:00', EndDate: '2025-08-23T00:00:00.000+00:00' }, '与文档请求示例同形:跨两天');
  assert.ok(parseEhDate(ehBetdataWindow('2025-08-21', '2025-08-21').StartDate), '拼出来的时刻自己都认不出');
});
test('④ 接线:拉取客户端的请求体用这个窗,不再传纯日期', () => {
  const body = code(regionFrom(read('src/integrations/elitehubz/betdata.ts'),
    'export async function ehFetchBetData(', null, 'K-06 拉取请求体'));
  assert.match(body, /const window = ehBetdataWindow\(startDate, endDate\);/, '时间窗没经唯一的拼法');
  assert.match(body, /\.\.\.window, PageNo: page/, '请求体没用那个窗');
  assert.doesNotMatch(body, /StartDate: startDate|EndDate: endDate/, '请求体又直接传了纯日期');
});
