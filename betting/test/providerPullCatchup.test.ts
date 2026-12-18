import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pullPlan, shiftDayKey, isDayKey, PULL_CATCHUP_MAX_DAYS } from '../src/lib/providerPullCursorSpec';
import { DEGRADED_OF } from '../src/lib/cronDegraded';
import { regionFrom } from './sliceAt';

// 战役「三方游戏修复」T02 · 盘点 #13(两家拉单按游标补拉 + 超期变黄)· #20(月单失败与拉单丢弃进黄灯)。

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const code = (src: string) => src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
const Y = '2026-09-14';

// ── ① 补拉计划 ─────────────────────────────────────────────────────────────

test('① 游标停在 5 天前 → 一轮补齐 5 天,拉到昨天', () => {
  const p = pullPlan(shiftDayKey(Y, -5), Y);
  assert.deepEqual(p.days, ['2026-09-10', '2026-09-11', '2026-09-12', '2026-09-13', '2026-09-14']);
  assert.equal(p.missedDayCount, 0);
});
test('① 游标停在 10 天前 → 补最近 7 天,更早的 3 天列为超期(给首尾)', () => {
  const p = pullPlan(shiftDayKey(Y, -10), Y);
  assert.equal(p.days.length, PULL_CATCHUP_MAX_DAYS);
  assert.equal(p.days[0], '2026-09-08');
  assert.equal(p.days[6], Y);
  assert.equal(p.missedDayCount, 3);
  assert.equal(p.missedFrom, '2026-09-05');
  assert.equal(p.missedTo, '2026-09-07');
});
test('① 没有游标 / 游标就是昨天 / 游标在未来 / 游标坏了 → 只拉昨天(与改造前一致)', () => {
  for (const c of [null, undefined, Y, '2026-09-20', 'garbage', '2026-02-30']) {
    const p = pullPlan(c, Y);
    assert.deepEqual(p.days, [Y], `游标 ${String(c)}`);
    assert.equal(p.missedDayCount, 0);
  }
});
test('① 跨月 / 跨年的日期串运算', () => {
  assert.equal(shiftDayKey('2026-03-01', -1), '2026-02-28');
  assert.equal(shiftDayKey('2026-12-31', 1), '2027-01-01');
  assert.equal(isDayKey('2026-02-30'), false);
  assert.deepEqual(pullPlan('2026-02-27', '2026-03-02').days, ['2026-02-28', '2026-03-01', '2026-03-02']);
});

// ── ② 接线:两家入口都按游标补拉(改回只拉昨天 → 红)────────────────────────────

test('② cryptogame 注单拉取按游标补拉,每拉成一天推一次游标', () => {
  const body = code(regionFrom(read('src/lib/cryptogameOrders.ts'),
    'export async function ingestYesterday(', 'export async function pruneOrders(', 'T02 cryptogame 补拉'));
  assert.match(body, /pullPlan\(cursorRow\?\.value \?\? null, yesterday\)/, '没按游标算要拉哪几天 —— 又只拉昨天了');
  assert.match(body, /for \(const day of plan\.days\)/);
  assert.match(body, /ingestOrders\(start\.getTime\(\), end\.getTime\(\)\)/, '逐日窗口没接到落库函数');
  assert.match(body, /update: \{ value: day \}/, '拉成了没推游标 —— 下一轮把拉过的日子算成超期');
  assert.doesNotMatch(body, /today\.getTime\(\) - 86_400_000/, '只拉前一日的旧写法回来了');
});
test('② EliteHubz 注单拉取按游标补拉,每拉成一天推一次游标', () => {
  const body = code(regionFrom(read('src/lib/elitehubzOrders.ts'),
    'export async function ingestEhYesterday(', 'export async function pruneEhOrders(', 'T02 EliteHubz 补拉'));
  assert.match(body, /pullPlan\(cursorRow\?\.value \?\? null, yesterday\)/, '没按游标算要拉哪几天 —— 又只拉昨天了');
  assert.match(body, /await ingestEhOrders\(day, day\)/);
  assert.match(body, /update: \{ value: day \}/);
  assert.doesNotMatch(body, /return ingestEhOrders\(day, day\);/, '只拉前一日的旧写法回来了');
});
test('② 月单失败计数:拉不到(函数内吞掉的那种)与复算抛错都进同一个计数', () => {
  const s = code(read('src/lib/cryptogameSettlement.ts'));
  const sweep = regionFrom(s, 'export async function sweepSettlementPeriods(', 'export async function sweepDailyStatements(', 'T02 月单计数');
  assert.match(sweep, /onFetchError: \(e\) => \{ errs\.push\(e\); \}/, '拉不到对方月单时 pullMonthlySettlement 返回 null,不接回调就数不到');
  assert.match(sweep, /failed\+\+;/);
  const pull = regionFrom(s, 'export async function pullMonthlySettlement(', 'const { providerShare, adjustments, payable } = monthlyTotals(their);', 'T02 月单拉取 catch');
  assert.match(pull, /opts\?\.onFetchError\?\.\(e\);\s*return null;/, '拉不到时没回报 —— 月单失败又变回零信号');
  const daily = regionFrom(s, 'export async function sweepDailyStatements(', 'export async function settlementOverview(', 'T02 日单入口');
  assert.match(daily, /res\.periodsFailed = periods\.failed;/, '月单失败数没进任务返回值 —— 判据读不到');
});

// ── ③ 降级判据:该黄的黄 · 正常的不黄(逐条各一条)──────────────────────────────

const cg = DEGRADED_OF['cryptogame-order-pull'];
const eh = DEGRADED_OF['elitehubz-betdata-pull'];
const daily = DEGRADED_OF['cryptogame-daily-statement'];
const CG_OK = {
  ingest: { fetched: 30, stored: 30, unknownPlayer: 0, malformed: 0, dayFallback: 0, missingBetFields: 0, days: [Y], missedDayCount: 0, missedFrom: null, missedTo: null },
  pruned: { deleted: 0, cutoff: 'x' },
};

test('③ cryptogame 拉单 · 超期未拉到 → 黄,说清缺哪几天', () => {
  const m = cg({ ingest: { ...CG_OK.ingest, missedDayCount: 3, missedFrom: '2026-09-05', missedTo: '2026-09-07' }, pruned: CG_OK.pruned });
  assert.match(m ?? '', /3 天超出补拉窗口/);
  assert.match(m ?? '', /2026-09-05 到 2026-09-07/);
});
test('③ cryptogame 拉单 · 认不出玩家 → 黄', () => {
  assert.match(cg({ ingest: { ...CG_OK.ingest, unknownPlayer: 4 }, pruned: CG_OK.pruned }) ?? '', /4 条的玩家在我方查无此人/);
});
test('③ cryptogame 拉单 · 格式坏丢弃 → 黄', () => {
  assert.match(cg({ ingest: { ...CG_OK.ingest, malformed: 2 }, pruned: CG_OK.pruned }) ?? '', /2 条注单缺交易号/);
});
test('③ cryptogame 拉单 · **正常的不许黄**:补了几天、无缺口、丢弃为 0', () => {
  assert.equal(cg({ ingest: { ...CG_OK.ingest, days: ['2026-09-10', '2026-09-11', Y], dayFallback: 5 }, pruned: CG_OK.pruned }), null);
});

test('③ EliteHubz 拉单 · 超期未拉到(= 超期仍未核对)→ 黄', () => {
  const m = eh({ ingest: { missedDayCount: 2, missedFrom: '2026-09-01', missedTo: '2026-09-02' }, pruned: { deleted: 0 }, reconcile: { red: 0 } });
  assert.match(m ?? '', /2 天超出补拉窗口/);
  assert.match(m ?? '', /不会再被逐笔勾对/);
});
test('③ EliteHubz 拉单 · **当天 / 近几天未核对照旧不黄**', () => {
  assert.equal(eh({
    ingest: { missedDayCount: 0, nonTerminal: 12, dayFallback: 1, days: [Y] }, pruned: { deleted: 0 },
    reconcile: { red: 0, theirsOnly: 0, amountDiff: 0, uncheckedDays: 2, lookbackDays: 3 },
  }), null, '把「未核对」接成黄 —— 新装的实例、在途的日子这一行会永远黄着');
});

test('③ 日对账 · 月单拉取失败 → 黄,带首例', () => {
  const m = daily({ scanned: 7, pulled: 7, diff: 0, unresolvable: 0, failed: 0, periodsPulled: 0, periodsFailed: 2, periodsFirstError: '2026-09:provider_http_502' });
  assert.match(m ?? '', /2 个月的月度结算单没拉到/);
  assert.match(m ?? '', /2026-09:provider_http_502/);
});
test('③ 日对账 · **月单成功不黄**', () => {
  assert.equal(daily({ scanned: 7, pulled: 7, diff: 1, unresolvable: 0, failed: 0, periodsPulled: 2, periodsFailed: 0, periodsFirstError: null }), null);
});
