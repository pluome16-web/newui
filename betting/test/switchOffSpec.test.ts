import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import {
  offSpansOf, nextSwitchOffLog, openSegments, backfillDateKeys, switchStatesOf,
  SWITCH_LOOKBACK_DAYS, type OffSpan,
} from '../src/lib/switchOffSpec';
import { rebateDayWindowUtc } from '../src/lib/rebate';

// 推广返佣 / 返水开关「关闭期间不补结」(PRD `docs/prd/2026-09-17-switch-off-no-backfill.md`)。
// 上半:纯函数行为;下半:接线(写对的函数真的接在两个结算方、「今日已打」与配置写入口上,每个落点各一条)。
// 真库上的结果在 `scripts/e2e-switch-off-no-backfill.ts`(推广与返水各一条,逐项证伪过)。

const TZ = 480; // UTC+8
const H = 3_600_000;
const day = (k: string) => rebateDayWindowUtc(k, TZ);
const at = (k: string, h: number) => new Date(day(k)[0].getTime() + h * H);
const iso = (d: Date) => d.toISOString();
const spansOf = (cfg: unknown, key: 'referral' | 'rebate'): OffSpan[] => {
  const p = offSpansOf(cfg, key);
  assert.ok(p.ok, '前置:记录应能解析');
  return p.spans;
};
const hours = (segs: Array<[Date, Date]>) => segs.map(([a, b]) => [(a.getTime() - day('2026-09-10')[0].getTime()) / H, (b.getTime() - day('2026-09-10')[0].getTime()) / H]);

test('① 开关状态:与 referralEnabled / rebateEnabledOf 同一判定(未配 = 开;非布尔不算关)', () => {
  assert.deepEqual(switchStatesOf({}), { referral: true, rebate: true });
  assert.deepEqual(switchStatesOf({ loyalty: { referralEnabled: false }, rebate: { enabled: false } }), { referral: false, rebate: false });
  assert.deepEqual(switchStatesOf({ loyalty: { referralEnabled: 'false' } }), { referral: true, rebate: true });
});

test('② 记录翻面:开→关追加「还关着」,关→开收口;没翻面返回 undefined(原样回写)', () => {
  const t1 = new Date('2026-09-10T02:00:00Z');
  const t2 = new Date('2026-09-10T07:00:00Z');
  const off = nextSwitchOffLog(undefined, { referral: true, rebate: true }, { referral: false, rebate: true }, t1);
  assert.deepEqual(off, { referral: [{ from: iso(t1), to: null }], rebate: [] });
  const on = nextSwitchOffLog(off, { referral: false, rebate: true }, { referral: true, rebate: true }, t2);
  assert.deepEqual(on, { referral: [{ from: iso(t1), to: iso(t2) }], rebate: [] });
  assert.equal(nextSwitchOffLog(on, { referral: true, rebate: true }, { referral: true, rebate: true }, t2), undefined);
});

test('③ 存量(Q5-A):上线前就关着、没有记录 —— 关着时视为一直关;打开时记成「此刻之前一律关着」', () => {
  const cfg = { loyalty: { referralEnabled: false } };
  assert.deepEqual(spansOf(cfg, 'referral'), [{ from: -Infinity, to: Infinity }], '关着且无记录 → 一直关着');
  const t = new Date('2026-09-10T07:00:00Z');
  const log = nextSwitchOffLog(undefined, { referral: false, rebate: true }, { referral: true, rebate: true }, t);
  assert.deepEqual(log?.referral, [{ from: null, to: iso(t) }], '打开时没有「还关着」的那条 → 补一条从无穷早到此刻');
  const reopened = spansOf({ switchOffLog: log }, 'referral');
  assert.deepEqual(openSegments(...day('2026-09-09'), null, reopened), [], '打开之前的日子一律不结');
});

test('④ 清理:只留补结看得到的那段;还关着的永不删', () => {
  const now = new Date('2026-09-10T00:00:00Z');
  const old = new Date(now.getTime() - (SWITCH_LOOKBACK_DAYS + 1) * 24 * H);
  const recent = new Date(now.getTime() - 5 * 24 * H);
  const before = { referral: [{ from: iso(old), to: iso(old) }, { from: iso(recent), to: iso(recent) }], rebate: [{ from: iso(old), to: null }] };
  const out = nextSwitchOffLog(before, { referral: true, rebate: false }, { referral: false, rebate: false }, now);
  assert.deepEqual(out?.referral, [{ from: iso(recent), to: iso(recent) }, { from: iso(now), to: null }], '超过回看天数的旧记录删掉');
  assert.deepEqual(out?.rebate, [{ from: iso(old), to: null }], '还关着的那条再老也不删');
});

test('⑤ 损坏:解析返回 ok:false(调用方不许猜);翻面时那一条换成「此刻之前一律关着」', () => {
  assert.equal(offSpansOf({ switchOffLog: 'x' }, 'referral').ok, false);
  assert.equal(offSpansOf({ switchOffLog: { referral: {} } }, 'referral').ok, false);
  assert.equal(offSpansOf({ switchOffLog: { referral: [{ from: 'abc', to: null }] } }, 'referral').ok, false);
  assert.equal(offSpansOf({ switchOffLog: { referral: [{ from: '2026-09-10T05:00:00Z', to: '2026-09-10T01:00:00Z' }] } }, 'referral').ok, false, '起点晚于终点');
  const t = new Date('2026-09-10T07:00:00Z');
  const bad = { referral: [{ from: 'abc', to: null }], rebate: 7 };
  const out = nextSwitchOffLog(bad, { referral: false, rebate: true }, { referral: true, rebate: true }, t);
  assert.deepEqual(out?.referral, [{ from: null, to: iso(t) }], '翻面的那一条:此刻之前一律关着');
  assert.equal(out?.rebate, 7, '没翻面的那一条原样留着(结算读到损坏会亮黄灯),不替运营改写');
  const top = nextSwitchOffLog('坏了', { referral: true, rebate: false }, { referral: false, rebate: false }, t);
  assert.deepEqual(top, { referral: [{ from: null, to: null }], rebate: [{ from: null, to: null }] }, '整份记录坏了:两个开关都倒向关着');
});

test('⑥ 切段:一天里关 10:00–15:00 → 只剩前后两段;边界半开(关的那一刻起不算,开的那一刻起算)', () => {
  const k = '2026-09-10';
  const spans = [{ from: at(k, 10).getTime(), to: at(k, 15).getTime() }];
  assert.deepEqual(hours(openSegments(...day(k), null, spans)), [[0, 10], [15, 24]]);
  assert.deepEqual(hours(openSegments(...day(k), at(k, 12), spans)), [[15, 24]], '起算时刻与关闭时段叠加');
  assert.deepEqual(hours(openSegments(...day(k), null, [{ from: -Infinity, to: at(k, 6).getTime() }])), [[6, 24]], '从无穷早关到 6 点');
  assert.deepEqual(openSegments(...day(k), null, [{ from: at(k, 3).getTime(), to: Infinity }]).length, 1, '3 点关、一直关着');
  assert.deepEqual(openSegments(...day(k), at('2026-09-11', 1), []), [], '整天早于起算时刻');
  assert.deepEqual(hours(openSegments(...day(k), null, [])), [[0, 24]], '没有记录 = 整天开着(与改前逐字一致)');
});

test('⑦ 补哪几天(Q3-A):整天关着的日子不占名额,关之前开着的日子不丢', () => {
  // 15 日开着;16 日 00:30 关;20 日打开。20 日跑时应补 19 日(20 日前的最后一天)往前数「有开着时段的日子」。
  const spans = [{ from: at('2026-09-16', 0.5).getTime(), to: at('2026-09-20', 9).getTime() }];
  const keys = backfillDateKeys({ yesterdayKey: '2026-09-19', tzOffsetMin: TZ, since: null, spans, want: 3 });
  assert.deepEqual(keys, ['2026-09-16', '2026-09-15', '2026-09-14'], '17–19 全关跳过;16 日还有 00:00–00:30 开着;15 日照结');
  assert.deepEqual(backfillDateKeys({ yesterdayKey: '2026-09-19', tzOffsetMin: TZ, since: null, spans: [], want: 3 }),
    ['2026-09-19', '2026-09-18', '2026-09-17'], '没有记录 = 与改前一样,日历上最近 3 天');
  assert.deepEqual(backfillDateKeys({ yesterdayKey: '2026-09-19', tzOffsetMin: TZ, since: at('2026-09-18', 5), spans: [], want: 3 }),
    ['2026-09-19', '2026-09-18'], '整天早于起算就停');
  assert.deepEqual(backfillDateKeys({ yesterdayKey: '2026-09-19', tzOffsetMin: TZ, since: null, spans: [{ from: -Infinity, to: Infinity }], want: 3 }),
    [], '一直关着 → 一天都不结,最多看回看天数就停');
});

// ── 接线 ─────────────────────────────────────────────────────────────────
const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const code = (s: string) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

test('⑧ 接线 · 配置写入口:改前状态在调用方修改之前取,记录只由这里写(调用方塞的值作废)', () => {
  const fn = regionFrom(code(read('src/lib/tenant.ts')), 'export async function updateTenantConfigInTx', 'export async function lockTenantConfigInTx', '写入口');
  const before = fn.indexOf('const beforeStates = switchStatesOf(cfg);');
  const mutate = fn.indexOf('await mutate(cfg);');
  assert.ok(before > 0 && mutate > before, '改前状态没在 mutate 之前取 —— 调用方原地改嵌套对象后就分不出改前改后,翻面永远记不上');
  assert.match(fn, /nextSwitchOffLog\(beforeLog, beforeStates, switchStatesOf\(cfg\), new Date\(\)\)/, '写入口没记翻面');
  assert.match(fn, /\n\s*if \(nextLog\) cfg\[SWITCH_OFF_LOG_KEY\] = nextLog;/, '算出了新记录却没写回配置 —— 开关翻面永远记不上,关闭期间的投注照样补结');
  assert.match(fn, /else cfg\[SWITCH_OFF_LOG_KEY\] = beforeLog;/, '没翻面时没把调用方塞进来的值覆盖回旧记录 —— 一次整包保存就能冲掉历史');
  assert.match(fn, /else if \(beforeLog === undefined\) delete cfg\[SWITCH_OFF_LOG_KEY\];/, '原来没有记录时,调用方塞进来的值没被删掉');
});

test('⑨ 接线 · 推广按天:单日窗口经 openSegments(传起算时刻 + 推广开关记录),补结天数经 backfillDateKeys', () => {
  const daily = code(read('src/lib/referralDaily.ts'));
  const day = regionFrom(daily, 'export async function settleReferralDay(', 'async function settleReferrerDay', '推广 · 单日');
  assert.match(day, /const segments = openSegments\(dayStart, dayEnd, since, offSpansOrThrow\(tenant, 'referral'\)\);/, '推广单日没按开关记录切段');
  assert.match(day, /if \(segments\.length === 0\) return out;/, '整天关着的日子没短路');
  assert.match(day, /aggregateDailyTurnover\(tenant, segments, resolve\)/, '汇总没用切好的段');
  const all = regionFrom(daily, 'export async function settleReferralDaily(', 'export async function settleReferralDailyAll', '推广 · 租户入口');
  assert.match(all, /backfillDateKeys\(\{[\s\S]{0,200}spans: offSpansOrThrow\(tenant, 'referral'\), want: REFERRAL_BACKFILL_DAYS,/, '补结天数没按「有开着时段的日子」数');
  assert.doesNotMatch(all, /for \(let i = 0; i < REFERRAL_BACKFILL_DAYS/, '又回到按日历数 3 天 —— 关得久一点,关之前没结的那天就丢');
});

test('⑩ 接线 · 返水日结:补结天数经 backfillDateKeys(返水开关记录)', () => {
  const acc = code(read('src/lib/rebateAccrual.ts'));
  const fn = regionFrom(acc, 'export async function settleDailyRebate(', 'export interface DailyVenueBucket', '返水 · 租户入口');
  assert.match(fn, /const spans = offSpansOrThrow\(tenant, 'rebate'\);/, '返水日结没读返水开关记录');
  assert.match(fn, /backfillDateKeys\(\{[\s\S]{0,160}since: null, spans, want: BACKFILL_DAYS,/, '返水补结天数没按「有开着时段的日子」数');
  assert.doesNotMatch(fn, /for \(let i = 0; i < BACKFILL_DAYS/, '返水又回到按日历数 3 天');
});

test('⑪ 接线 · 返水切段放在次日结算与「今日已打」共用的那一个函数里', () => {
  const acc = code(read('src/lib/rebateAccrual.ts'));
  const fn = regionFrom(acc, 'export async function aggregateDailyVenueBuckets', 'export async function todayDailyVenueTurnover', '返水 · 分桶');
  assert.match(fn, /const segments = openSegments\(dayStart, dayEnd, null, offSpansOrThrow\(tenant, 'rebate'\)\);/, '返水分桶没按开关记录切段');
  assert.match(fn, /aggregateDailyTurnover\(tenant, segments, resolve, opts\)/, '返水分桶没用切好的段');
  const today = regionFrom(acc, 'export async function todayDailyVenueTurnover', 'async function settleDailyRebateForDate', '返水 · 今日已打');
  assert.match(today, /aggregateDailyVenueBuckets\(/, '「今日已打」不再走共用分桶 —— 两边口径会分叉');
  assert.match(today, /catch \(e\) \{[\s\S]{0,160}return \{ status: 'failed' \};/, '记录损坏时「今日已打」没返回 failed —— 会显示 0,阶梯卡片说反话');
});

test('⑫ 关闭记录不许进接口 zod(只由写入口写)', () => {
  for (const f of ['src/app/api/admin/tenant/route.ts', 'src/app/api/admin/tenants/[id]/config/route.ts']) {
    assert.doesNotMatch(code(read(f)), /switchOffLog/, `${f} 碰了关闭记录 —— 运营 / 任意请求可以改写历史,把关闭期间的投注算回来`);
  }
});
