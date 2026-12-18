// 六合彩期次「开奖日期」+ 生肖年按它解析(2026-09-12 战役「六合彩修复」T21)。
//
// 缺陷形状:系统里**没有「这一期哪天开奖」这个事实**,建期就拿 `closeAt`(封盘时刻)当开奖时刻
// 去解析生肖年。封盘与开奖跨春节的那一期整期的生肖、家野肖、**本命肖赔率**全错;运营漏配某一年
// 时更糟 —— 静默退到「最早一年」,一条都没配就硬默认马年,**零信号**。
//
// 判定口径全部抽在纯层 `src/lib/lotteryConfig.ts`,所以下面**能喂真实数据形状跑一遍**,
// 而不是 grep 源码(纪律 ②ˣ:grep 能证明某个符号出现过,永远证明不了它此刻指的是什么)。
// 源码守卫只用来钉「接线」与「不许退回去」那几件 grep 才看得见的事(纪律 ②⁗)。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom, fnBody } from './sliceAt';
import {
  defaultLotteryConfig, normalizeYearMappings, requireYearMapping, resolveYearMapping, resolveYearMappingByDay,
  lotteryDayOf, LOTTERY_DAY_TZ_OFFSET_MIN, isDrawDate, drawDateOrFallback,
  yearBoundaryStartAt, yearBoundaryDay, yearMappingSpanDays, YEAR_MAPPING_MAX_SPAN_DAYS,
  YEAR_MAPPING_MIN_SPAN_DAYS, classifyYearMappingSpan, yearMappingsSaveCheck,
} from '../src/lib/lotteryConfig';
import { tenantDayKey } from '../src/lib/cashbackPeriods';
import { DEFAULT_WUXING_HORSE } from '../src/lib/lotteryRules';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
/** 滤掉整行注释:守卫要落在真用法上,不能被解释性文字触发(纪律 ②′)。 */
const code = (p: string) => read(p).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

const WUXING_GOAT = { GOLD: [3], WOOD: [4], WATER: [5], FIRE: [6], EARTH: [7] };
const WUXING_EMPTY = { GOLD: [], WOOD: [], WATER: [], FIRE: [], EARTH: [] };

/** 年界:马年 2026-02-17、羊年 2027-02-07(都按香港时间那一天)。 */
function cfg2(...extra: Array<{ startAt: string; zodiacYear: string; wuxing: Record<string, number[]> }>) {
  const c = defaultLotteryConfig('RAT'); // 顶层单值故意配成鼠年:任何一条断言读到「鼠」就是读错了地方
  c.yearMappings = normalizeYearMappings([
    { startAt: yearBoundaryStartAt('2026-02-17'), zodiacYear: 'HORSE', wuxing: DEFAULT_WUXING_HORSE },
    { startAt: yearBoundaryStartAt('2027-02-07'), zodiacYear: 'GOAT', wuxing: WUXING_GOAT },
    ...extra,
  ]);
  return c;
}

// ── 一、日历日按 UTC+8,不是租户时区 ────────────────────────────────────────

test('日历日按香港时间 UTC+8 折:香港初一凌晨那一刻属于初一,不属于除夕', () => {
  assert.equal(LOTTERY_DAY_TZ_OFFSET_MIN, 480, '偏移不是 +480 了 —— 彩种所在地是香港,不是谁的租户时区');
  // 2027-02-06T16:30Z = 香港 2027-02-07 00:30(初一凌晨)
  assert.equal(lotteryDayOf(new Date('2027-02-06T16:30:00Z')), '2027-02-07');
  assert.equal(lotteryDayOf(new Date('2027-02-06T15:59:00Z')), '2027-02-06', '香港 23:59 仍是前一天');
});

test('**租户时区改成别的值,这一维不跟着变** —— 它是彩种的属性,不是租户的', () => {
  const at = new Date('2027-02-06T16:30:00Z'); // 香港 02-07 00:30
  assert.equal(lotteryDayOf(at), '2027-02-07');
  // 同一时刻按别的租户时区折出来是**另一天** —— 正是不许用租户时区的理由:
  // 某租户配成 UTC−5 时,香港初一凌晨开的那一期会落在除夕 → 判成上一个生肖年 → 本命肖赔率全错。
  assert.equal(tenantDayKey(at, 0), '2027-02-06', '夹具自检:UTC+0 折出来必须与 +8 不同,否则这条证明不了任何事');
  assert.equal(tenantDayKey(at, -300), '2027-02-06');
  assert.notEqual(lotteryDayOf(at), tenantDayKey(at, -300));
});

test('源码:生肖年这条路上不许出现 `tenantTzOffsetMin`', () => {
  const src = code('src/lib/lotteryConfig.ts');
  assert.doesNotMatch(src, /tenantTzOffsetMin/,
    '纯层引了租户时区 —— 别处(报表 / 返水 / 限领周期)都在用它,顺手「统一」过来就是上面那条用例描述的缺陷');
  assert.match(src, /export const LOTTERY_DAY_TZ_OFFSET_MIN = 480/, '具名常量没了,下一个人会以为 480 是个魔数');
});

// ── 二、跨春节那一期(本单要修的那一档) ────────────────────────────────────

test('**跨春节判对**:封盘在除夕、开奖日填初一 → 新的一年;改回除夕 → 旧的一年', () => {
  const c = cfg2();
  const chuyi = requireYearMapping(c, '2027-02-07');
  assert.equal(chuyi.ok && chuyi.zodiacYear, 'GOAT', '开奖日填初一却判成旧年 —— 这正是今天判错的那一档');
  const chuxi = requireYearMapping(c, '2027-02-06');
  assert.equal(chuxi.ok && chuxi.zodiacYear, 'HORSE', '开奖日填除夕应当还是旧年');
});

test('年界比的是**哪一天**、不是那一刻:年界当天晚一点落库,当天开奖仍算新年', () => {
  const c = defaultLotteryConfig('RAT');
  // 故意造一条「当天 12:00(香港)」的年界 —— 改之前按时刻比,同一天早上开奖会被判成旧年。
  c.yearMappings = normalizeYearMappings([
    { startAt: yearBoundaryStartAt('2026-02-17'), zodiacYear: 'HORSE', wuxing: DEFAULT_WUXING_HORSE },
    { startAt: '2027-02-07T04:00:00Z', zodiacYear: 'GOAT', wuxing: WUXING_GOAT }, // 香港 12:00
  ]);
  const r = requireYearMapping(c, '2027-02-07');
  assert.equal(r.ok && r.zodiacYear, 'GOAT', '年界当天就该按新年算 —— 边界不许再依赖运营填的那个时刻');
});

// ── 三、漏配 fail-closed:**两道闸,少一道就还是静默** ──────────────────────

test('闸一 · 一条年映射都没配 → 拒建(不是硬默认马年)', () => {
  const c = defaultLotteryConfig('RAT');
  c.yearMappings = [];
  const r = requireYearMapping(c, '2027-02-07');
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.reason, 'unconfigured');
  assert.match(!r.ok ? r.message : '', /六合彩配置/, '拒绝理由要说得出去哪补');
});

test('闸一 · 开奖日期早于所有年界 → 拒建(不是退到最早一年)', () => {
  const r = requireYearMapping(cfg2(), '2025-06-01');
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.reason, 'beforeAll');
});

test('闸一的提示**不按公历年点名**(D-223):年界配在春节、开奖日在同年春节前 → 叫运营补「起点早于开奖日」的那条', () => {
  // 最早一条是 2026-02-17 马年;2026-01-20 早于它。按公历年点名会说「补 2026 年」—— 而 2026 那条已经配了。
  const r = requireYearMapping(cfg2(), '2026-01-20');
  assert.equal(!r.ok && r.reason, 'beforeAll');
  const msg = !r.ok ? r.message : '';
  assert.match(msg, /起点早于 2026-01-20 的年界/, '提示没点名「起点早于开奖日期」');
  assert.doesNotMatch(msg, /补 2026 年/, '提示又按公历年点名了 —— 2026 年那条已经配了,运营会去找一个不存在的缺口');
});

// ── 三′、闸三 · 中间漏配一年(2026-09-13 晚 D-223,T15 返修 §8.3)────────────────
// 此前这一节只有「两道闸」,而它们都只看两端:配 2026、2028 漏 2027 时,2027 年的日期
// 两道闸都放行、静默套用 2026 的生肖。判「只有两道闸」的旧假设已失效,下面按四档断。

test('纯口径:年界到开奖日期的天数(闸三的唯一算法)', () => {
  assert.equal(yearMappingSpanDays('2026-02-17', '2026-02-17'), 0);
  assert.equal(yearMappingSpanDays('2026-02-17', '2027-02-06'), 354);
  assert.equal(yearMappingSpanDays('2023-01-22', '2024-02-10'), 384, '闰月年 384 天仍在一年之内');
  assert.equal(YEAR_MAPPING_MAX_SPAN_DAYS, 385);
  assert.equal(YEAR_MAPPING_MIN_SPAN_DAYS, 353, '农历年最短 353 天(补充 PRD year-mapping-gap)');
});

// ── 三″、闸三的盲区(2026-09-14 补充 PRD year-mapping-gap,收口关卡 G-1)────────────────
// D-223 原判据「所取年界到开奖日期超过 385 天」漏掉缺年那一年的头约 30 天:只配马 2026-02-17 + 猴 2028-01-26 时,
// 2027-02-06 / 02-20 / 03-09 照样建成马年(关卡实测)。新判据:有下一条年界 N 且 P→N 超过 385 天,
// 开奖日期离 P 不少于 353 天 → 拒;没有 N 时维持旧规则。下面每一条都点名那一天,证伪时看得出拆的是哪一边。

const ymOf = (bounds: [string, string][]) => {
  const c = defaultLotteryConfig('RAT');
  c.yearMappings = normalizeYearMappings(bounds.map(([day, z]) => ({ startAt: yearBoundaryStartAt(day), zodiacYear: z, wuxing: DEFAULT_WUXING_HORSE })));
  return c;
};
const GAP_708 = [['2026-02-17', 'HORSE'], ['2028-01-26', 'MONKEY']] as [string, string][];
const GAP_MESSAGE = (d: string) =>
  `开奖日期 ${d} 落在「2026-02-17 起的马年」与「2028-01-26 起的猴年」之间,两条年界相隔 708 天,中间缺了一年 —— 请先在「六合彩配置」页补上缺的那一年,否则本期会套用马年的生肖与五行`;

test('纯口径:相邻年界间隔 352 / 353 / 385 / 386 / 708 天的判定(建期闸三与保存校验共用)', () => {
  assert.equal(classifyYearMappingSpan(352), 'tooClose');
  assert.equal(classifyYearMappingSpan(353), 'ok', '353 天是最短农历年,必须合法');
  assert.equal(classifyYearMappingSpan(385), 'ok', '385 天是最长农历年,必须合法');
  assert.equal(classifyYearMappingSpan(386), 'missingYear');
  assert.equal(classifyYearMappingSpan(708), 'missingYear');
  assert.equal(classifyYearMappingSpan(0), 'tooClose', '同一天两条年界');
});

test('**闸三 · 报告那组逐日**:缺羊年时离马年年界不少于 353 天的日子全拒、原因同一句;352 天及以前放行', () => {
  const gap = ymOf(GAP_708);
  // 逐日收集、一次报出:遇到第一天就停的话,证伪时只点得到最早那一天,看不出拆掉的是哪一段
  const wrong: string[] = [];
  for (const d of ['2027-02-05', '2027-02-06', '2027-02-20', '2027-03-09', '2027-03-10', '2027-06-01']) {
    const r = requireYearMapping(gap, d);
    const span = yearMappingSpanDays('2026-02-17', d);
    if (r.ok) wrong.push(`${d}(离马年年界 ${span} 天)应拒却放行、判成${r.zodiacYear}`);
    else if (r.reason !== 'gapYear' || r.message !== GAP_MESSAGE(d)) wrong.push(`${d}(离马年年界 ${span} 天)拒绝档或话术不对:${r.reason} · ${r.message}`);
  }
  for (const [d, why] of [['2027-02-04', '离马年年界 352 天,一定还在马年'], ['2026-12-01', '离马年年界 287 天']] as const) {
    const r = requireYearMapping(gap, d);
    if (!(r.ok && r.zodiacYear === 'HORSE')) wrong.push(`${d}(${why})应放行并判马年,实为 ${r.ok ? r.zodiacYear : r.message}`);
  }
  assert.deepEqual(wrong, [], `缺羊年盲区判错的日子:\n${wrong.join('\n')}`);
});

test('闸三 · 没有下一条年界时维持旧规则:离最后一条 353~364 天(同一公历年内)不许被新判据误拒', () => {
  const only = ymOf([['2026-01-01', 'HORSE']]);
  for (const d of ['2026-12-19', '2026-12-20', '2026-12-31']) {
    const r = requireYearMapping(only, d);
    assert.equal(r.ok && r.zodiacYear, 'HORSE', `${d}:只有一条年界(没有 N)时不该套新判据,实为 ${r.ok ? '' : r.message}`);
  }
});

test('闸三 · 配齐三年(1 月 1 日形态与真实春节形态)→ 全年每一天都放行,生肖年正确', () => {
  const shapes: [string, [string, string][]][] = [
    ['1 月 1 日', [['2026-01-01', 'HORSE'], ['2027-01-01', 'GOAT'], ['2028-01-01', 'MONKEY']]],
    ['真实春节', [['2026-02-17', 'HORSE'], ['2027-02-06', 'GOAT'], ['2028-01-26', 'MONKEY']]],
  ];
  for (const [name, bounds] of shapes) {
    const c = ymOf(bounds);
    let checked = 0;
    for (let t = Date.parse(`${bounds[0][0]}T00:00:00Z`); t <= Date.parse('2028-12-31T00:00:00Z'); t += 86_400_000) {
      const d = new Date(t).toISOString().slice(0, 10);
      const expected = bounds.filter(([b]) => b <= d).at(-1)![1];
      const r = requireYearMapping(c, d);
      assert.equal(r.ok ? r.zodiacYear : r.message, expected, `${name}形态 ${d}`);
      checked++;
    }
    assert.ok(checked > 1000, `${name}:前置 —— 应逐日查过三年,实为 ${checked} 天`);
  }
});

test('闸三 · 存量混用(马 2026-01-01 + 羊 2027-02-06,相隔 401 天):离马年年界不少于 353 天即拒;改成真实春节后放行', () => {
  const legacy = ymOf([['2026-01-01', 'HORSE'], ['2027-02-06', 'GOAT']]);
  const ok = requireYearMapping(legacy, '2026-12-19');
  assert.equal(ok.ok && ok.zodiacYear, 'HORSE', '2026-12-19(352 天)应放行');
  const r = requireYearMapping(legacy, '2026-12-20');
  assert.equal(!r.ok && r.reason, 'gapYear', '2026-12-20(353 天)应拒');
  assert.match(!r.ok ? r.message : '', /落在「2026-01-01 起的马年」与「2027-02-06 起的羊年」之间,两条年界相隔 401 天/, '话术要点名这一对');
  const fixed = ymOf([['2026-02-17', 'HORSE'], ['2027-02-06', 'GOAT']]);
  for (const [d, z] of [['2026-12-20', 'HORSE'], ['2027-02-05', 'HORSE'], ['2027-02-06', 'GOAT']] as const) {
    const f = requireYearMapping(fixed, d);
    assert.equal(f.ok && f.zodiacYear, z, `改成马 2026-02-17 之后 ${d} 应放行并判 ${z}`);
  }
});

test('**保存校验**:相邻间隔 708 → 拒并点名那一对;300 → 拒(太近);352 / 386 → 拒;353 / 385 → 放行', () => {
  const ym = (bounds: [string, string][]) => bounds.map(([day, z]) => ({ startAt: yearBoundaryStartAt(day), zodiacYear: z, wuxing: DEFAULT_WUXING_HORSE }));
  const gap = yearMappingsSaveCheck({ yearMappings: ym(GAP_708) });
  assert.equal(gap.ok, false, '708 天应拒存');
  assert.equal(!gap.ok && gap.message,
    '「2026-02-17 起的马年」与「2028-01-26 起的猴年」相隔 708 天,一个农历年只有 353–385 天 —— 中间缺了一年,请补上');
  const close = yearMappingsSaveCheck({ yearMappings: ym([['2026-02-17', 'HORSE'], ['2026-12-14', 'GOAT']]) });
  assert.equal(!close.ok && close.message,
    '「2026-02-17 起的马年」与「2026-12-14 起的羊年」相隔 300 天,一个农历年只有 353–385 天 —— 两条离得太近,请核对日期');
  const cases: [string, string, boolean][] = [['352', '2027-02-04', false], ['353', '2027-02-05', true], ['385', '2027-03-09', true], ['386', '2027-03-10', false]];
  for (const [n, bDay, pass] of cases) {
    assert.equal(yearMappingSpanDays('2026-02-17', bDay), Number(n), `夹具自检:${bDay} 离 2026-02-17 应为 ${n} 天`);
    assert.equal(yearMappingsSaveCheck({ yearMappings: ym([['2026-02-17', 'HORSE'], [bDay, 'GOAT']]) }).ok, pass, `间隔 ${n} 天应${pass ? '放行' : '拒存'}`);
  }
  // 顺序乱着提交:规范化(排序)之后再查,点名的是排序后的相邻那一对
  const shuffled = yearMappingsSaveCheck({ yearMappings: ym([['2028-01-26', 'MONKEY'], ['2027-02-06', 'GOAT'], ['2025-01-29', 'SNAKE'], ['2026-02-17', 'HORSE']]) });
  assert.equal(shuffled.ok, true, '四年配齐(乱序提交)应放行');
});

test('保存校验只看本次带没带年界:不带(默认赔率模板页只提交 plays)→ 不校验;带空数组 / 一条 → 放行', () => {
  assert.equal(yearMappingsSaveCheck({}).ok, true);
  assert.equal(yearMappingsSaveCheck({ yearMappings: [] }).ok, true);
  assert.equal(yearMappingsSaveCheck({ yearMappings: [{ startAt: yearBoundaryStartAt('2026-02-17'), zodiacYear: 'HORSE', wuxing: {} }] }).ok, true);
});

test('接线:保存配置先过年界间隔校验、不合格抛业务错,且在写库之前;只拿本次提交的 patch 判', () => {
  const body = fnBody(code('src/lib/lottery.ts'), 'saveLotteryConfig', '保存配置');
  assert.match(body, /const spans = yearMappingsSaveCheck\(patch\);\s*if \(!spans\.ok\) throw new LotteryError\(spans\.message\);/,
    '保存配置没有调 yearMappingsSaveCheck(patch) 并在不合格时抛 LotteryError —— 缺年配置会被静默存下,或者拿合并后的整份配置去判,连改赔率模板都会被拒');
  // 锚点随 T13c 改:写库从 `saveLotteryConfig` 里的 `prisma.lotteryConfig.upsert` 换成了带行锁的
  // 唯一写入口 `updateLotteryConfigLocked`(`lotteryConfigStore.ts`)。**只换锚点,判据一个字没动**:
  // 年界校验仍必须排在「开始写库」那一句之前。
  assert.ok(body.indexOf('yearMappingsSaveCheck(patch)') < body.indexOf('updateLotteryConfigLocked('), '校验必须在写库之前');
});

test('源码:353 / 385 只在常量声明处出现,判定一律经 classifyYearMappingSpan(建期闸三与保存校验同一份)', () => {
  const src = code('src/lib/lotteryConfig.ts');
  assert.deepEqual(src.match(/\b353\b/g) ?? [], ['353'], 'lotteryConfig.ts 里 353 出现在常量之外 —— 两处判定会漂开');
  assert.deepEqual(src.match(/\b385\b/g) ?? [], ['385'], 'lotteryConfig.ts 里 385 出现在常量之外');
  // 两个都是同步导出函数(`fnBody` 只认 `export async function`),按锚点切。
  const gate = regionFrom(src, 'export function requireYearMapping(', 'export function resolveYearMappingByDay(', '建期闸三');
  assert.match(gate, /classifyYearMappingSpan\(between\) === 'missingYear' && span >= YEAR_MAPPING_MIN_SPAN_DAYS/, '闸三没有按「P→N 缺年且离 P 不少于 353 天」判');
  const save = regionFrom(src, 'export function yearMappingsSaveCheck(', 'export function requireYearMapping(', '保存校验');
  assert.match(save, /classifyYearMappingSpan\(days\)/, '保存校验没有用共享的间隔判定');
});

test('**闸三 · 中间缺一年要拒**:配 2026、2028 漏 2027 → 2027 年的日期判 gapYear;配齐 → 放行', () => {
  const gap = defaultLotteryConfig('RAT');
  gap.yearMappings = normalizeYearMappings([
    { startAt: yearBoundaryStartAt('2026-02-17'), zodiacYear: 'HORSE', wuxing: DEFAULT_WUXING_HORSE },
    { startAt: yearBoundaryStartAt('2028-01-26'), zodiacYear: 'MONKEY', wuxing: WUXING_GOAT },
  ]);
  const r = requireYearMapping(gap, '2027-06-01');
  assert.equal(r.ok, false, '中间漏配 2027 却放行 —— 这一期会静默套用 2026 马年的生肖与本命肖赔率');
  assert.equal(!r.ok && r.reason, 'gapYear');
  assert.match(!r.ok ? r.message : '', /开奖日期 2027-06-01 落在「2026-02-17 起的马年」与「2028-01-26 起的猴年」之间/);
  // 同一份配置里,离马年年界 352 天的日期照常放行 —— 353 天起才可能进了下一年。
  // 勘误(2026-09-14):这一行原断言 2027-02-05(354 天…实为 353 天)放行,那正是 G-1 的盲区,补充 PRD 定它拒。
  const inYear = requireYearMapping(gap, '2027-02-04');
  assert.equal(inYear.ok && inYear.zodiacYear, 'HORSE', '离马年年界 352 天不该被当成缺年');
  // 配齐 2027 之后放行
  const full = defaultLotteryConfig('RAT');
  full.yearMappings = normalizeYearMappings([...gap.yearMappings, { startAt: yearBoundaryStartAt('2027-02-06'), zodiacYear: 'GOAT', wuxing: WUXING_GOAT }]);
  const ok = requireYearMapping(full, '2027-06-01');
  assert.equal(ok.ok && ok.zodiacYear, 'GOAT', '补上 2027 那条之后应当放行');
});

test('接线:建期缺年时拒建、原因原样用 requireYearMapping 的那句话(含 gapYear 那档)', () => {
  const src = code('src/lib/lottery.ts');
  const body = regionFrom(src, 'export async function createDraw(', 'const warnings', '建期函数体');
  assert.match(body, /const picked = requireYearMapping\(cfg, args\.drawDate\);\s*if \(!picked\.ok\) throw new LotteryError\(picked\.message\);/,
    '建期没有在 requireYearMapping 不通过时拒建、或没有原样抛出它那句话 —— 第四档 gapYear 在建期上会失效');
});

test('**闸二 · 漏配下一年也要拒**:配到 2027 为止,建 2028 年的期必须被拒', () => {
  // 这一档闸一拦不到(它是「晚于」不是「早于」):年映射只有起点没有终点,
  // 取「年界 ≤ 开奖日 中最新的一条」会**静默套用 2027 的映射**,整期生肖 / 家野肖 / 本命肖赔率全错。
  const r = requireYearMapping(cfg2(), '2028-03-01');
  assert.equal(r.ok, false, '配到 2027 却建 2028 的期,居然放行了 —— 那一期会套用 2027 的生肖与五行且零信号');
  assert.equal(!r.ok && r.reason, 'yearAhead');
  const msg = !r.ok ? r.message : '';
  assert.match(msg, /2028/, '拒绝理由要说出缺的是哪一年');
  assert.match(msg, /2027/, '拒绝理由要说出目前配到哪一年,否则运营不知道该补几条');
});

test('**闸二不许放宽成「跨一个公历年也放行」**:元旦起未配下一年即拒,这是刻意的', () => {
  // 放宽成 `> Ylast + 1` 才拒的话,下面这条会放行 —— 而那恰好是「2028 春节之后仍未配 2028」,
  // 落回静默套错年,正是闸二要消灭的形态。PO 已知情并接受「元旦起未配下一年即拒建」。
  const c = cfg2();
  assert.equal(requireYearMapping(c, '2028-01-01').ok, false, '2028 元旦当天就该拒 —— 放宽一年的写法在这里会绿');
  assert.equal(requireYearMapping(c, '2028-12-31').ok, false);
  // 补上 2028 那一条之后立刻放行(闸不是把人永久挡在外面,是逼他去配)。
  const c2 = cfg2({ startAt: yearBoundaryStartAt('2028-01-26'), zodiacYear: 'MONKEY', wuxing: WUXING_GOAT });
  assert.equal(requireYearMapping(c2, '2028-03-01').ok, true, '补了 2028 的映射之后应当能建期');
});

test('**宽容版不许被一并改掉**:同一份漏配的配置,配置页展示与玩家侧回退仍然给得出值', () => {
  const c = cfg2(); // 配到 2027
  assert.equal(requireYearMapping(c, '2028-03-01').ok, false, '夹具自检:这份配置对建期确实是拒的');
  // 这两处手上没有期次(配置页展示「当前生效的生肖年」· 玩家侧快照缺格时的回退),
  // 不能因为运营没配就 500 —— 它们仍然走宽容版。
  assert.equal(resolveYearMappingByDay(c, '2028-03-01').zodiacYear, 'GOAT');
  assert.equal(resolveYearMapping(c, new Date('2028-03-01T00:00:00Z')).zodiacYear, 'GOAT');
  const empty = defaultLotteryConfig('RAT'); empty.yearMappings = [];
  assert.equal(resolveYearMapping(empty, new Date('2028-03-01T00:00:00Z')).zodiacYear, 'HORSE', '一条都没配时宽容版仍是硬默认马年');
});

test('那一年配了映射但五行为空 → **不拒建**,回退系统默认五行并标记要提示运营(Q-3 = A)', () => {
  const c = cfg2();
  c.yearMappings = normalizeYearMappings([{ startAt: yearBoundaryStartAt('2026-02-17'), zodiacYear: 'HORSE', wuxing: WUXING_EMPTY }]);
  const r = requireYearMapping(c, '2026-06-01');
  assert.equal(r.ok, true, '五行没填不该把彩票停售');
  assert.equal(r.ok && r.wuxingFallback, true, '没标记 = 运营看不到任何提示 = 静默用默认五行');
  assert.deepEqual(r.ok && r.wuxing, DEFAULT_WUXING_HORSE);
});

// ── 四、年界的读写口径(Q-8:运营坐在哪个时区不再影响年界是哪一天)──────────

test('年界读写互逆,且与运营浏览器时区无关', () => {
  assert.equal(yearBoundaryStartAt('2027-02-07'), '2027-02-06T16:00:00.000Z', '香港 2027-02-07 00:00 就是这个瞬间');
  assert.equal(yearBoundaryDay({ startAt: yearBoundaryStartAt('2027-02-07'), zodiacYear: 'GOAT', wuxing: {} }), '2027-02-07');
  // 改之前的写法:UTC+9 的机器上选「2027-02-07 00:00」→ toISOString() 给 2027-02-06T15:00Z
  // → 按 UTC+8 折日历日得 02-06,**年界差一天**。折算脚本修的就是这种存量行。
  assert.equal(yearBoundaryDay({ startAt: '2027-02-06T15:00:00.000Z', zodiacYear: 'GOAT', wuxing: {} }), '2027-02-06');
});

test('源码:配置页的年界输入只选日期,写库只经 `yearBoundaryStartAt`', () => {
  const f = 'src/app/admin/lottery-config/LotteryConfigTabs.tsx';
  const seg = regionFrom(code(f), '<span>起始日期', '</Space>', '年界输入框');
  assert.doesNotMatch(seg, /showTime/, '年界又能选时刻了 —— 那个时刻会按运营浏览器本地时区解释,年界随之差一天');
  assert.doesNotMatch(seg, /toISOString\(\)/, '年界又直接 toISOString() 落库了 —— 存的是运营此刻所在时区的瞬间');
  assert.match(seg, /yearBoundaryStartAt\(d\.format\('YYYY-MM-DD'\)\)/, '写库没走唯一那个写入函数');
  assert.match(seg, /yearBoundaryDay\(m\)/, '显示没走唯一那个读出函数');
});

test('源码:配置页那两句文案跟着新规则走(改了机制,名字不许还活在运营文案里)', () => {
  const src = read('src/app/admin/lottery-config/LotteryConfigTabs.tsx');
  assert.doesNotMatch(src, /按每期<b>开奖时刻<\/b>自动匹配/, '还写着「按开奖时刻匹配」—— 现在是按开奖日期');
  assert.doesNotMatch(src, /未配置时系统按马年默认展示\/判定/, '还写着「不配也行」—— 现在没配是直接拒建,这句在劝运营别配');
  assert.match(src, /建期会被直接拒绝/, '没配年映射时要说清后果是建期被拒');
});

// ── 五、过渡期兜底与格式 ───────────────────────────────────────────────────

test('开奖日期格式:认 YYYY-MM-DD,拒掉 2026-02-31 这种合法形状的假日期', () => {
  assert.equal(isDrawDate('2026-02-17'), true);
  assert.equal(isDrawDate('2026-02-31'), false);
  assert.equal(isDrawDate('2026-2-7'), false);
  assert.equal(isDrawDate(null), false);
});

test('读侧兜底:存量期次(开奖日期为空)退到它 closeAt 的那一天,不显示空白', () => {
  assert.equal(drawDateOrFallback('2027-02-07', new Date('2020-01-01T00:00:00Z')), '2027-02-07', '有值就必须用值');
  assert.equal(drawDateOrFallback(null, new Date('2027-02-06T16:30:00Z')), '2027-02-07', '按香港那一天退');
  assert.equal(drawDateOrFallback('坏数据', new Date('2027-02-06T16:30:00Z')), '2027-02-07');
});

// ── 六、接线(纯函数写对、接错地方,故障形态一模一样 —— 纪律 ②⁗)──────────
//
// 下面五条各自钉一个**落点**,不合并成「至少有一处」(纪律 ②⁷):
// 合并之后拆掉其中任何一处照样绿,而那正是「有一处漏了」的形态。

test('接线① 建期按**开奖日期**解析,不许改回 `closeAt`', () => {
  const body = fnBody(code('src/lib/lottery.ts'), 'createDraw', '建期的年份解析');
  assert.match(body, /requireYearMapping\(cfg, args\.drawDate\)/, '建期没有按本期开奖日期解析生肖年');
  assert.doesNotMatch(body, /(requireYearMapping|resolveYearMapping\w*)\(cfg, args\.closeAt\)/,
    '又拿封盘时刻当开奖时刻猜了 —— 封盘与开奖跨春节的那一期整期生肖 / 家野肖 / 本命肖赔率全错');
  assert.doesNotMatch(body, /resolveYearMapping\w*\(/, '建期走了宽容版 —— 漏配那一年会被静默套上别的年份,而那正是本单要消灭的');
});

test('接线② 开奖日期入参**没有默认值**,也不许在建期里给它兜底', () => {
  const src = code('src/lib/lottery.ts');
  const sig = regionFrom(src, 'export async function createDraw', '): Promise<CreatedDraw>', 'createDraw 的签名');
  assert.match(sig, /drawDate: string;/, '入参不是必填的 string 了');
  assert.doesNotMatch(sig, /drawDate\?/, '开奖日期变成可选了 —— 「忘了传」会静默退回今天的近似');
  const body = fnBody(src, 'createDraw', '建期入参兜底');
  assert.doesNotMatch(body, /args\.drawDate\s*(\?\?|\|\|)/,
    '给开奖日期加了兜底 —— 那条路上「忘了传」就等于拿 closeAt 猜,正是本单要消灭的形态');
  // 读侧兜底只服务存量行,新建路径不许依赖它。
  assert.doesNotMatch(body, /drawDateOrFallback/, '建期用上了过渡期兜底 —— 那是给存量读侧的,不是给新建的');
});

test('接线③ 建期接口只收**单期对象**,不许退回数组', () => {
  const seg = regionFrom(code('src/app/api/admin/lottery/route.ts'), 'const createSchema', '});', '建期请求 schema');
  assert.doesNotMatch(seg, /draws\s*:/, '建期接口又收 `draws[]` 了 —— 一批期次共用一个开奖日期,正是本单要消灭的近似');
  assert.doesNotMatch(seg, /z\.array/, '同上:数组形态回来了');
  for (const k of ['issue', 'drawDate', 'closeAt']) {
    assert.match(seg, new RegExp(`${k}:`), `建期 schema 少了 ${k}`);
  }
  // zod 默认剥掉未声明的键:开奖日期没声明的话会被**静默丢掉**,而不是报错(盘点 #1 的形状)。
  assert.match(seg, /isDrawDate/, '开奖日期没有过格式校验');
});

test('接线④ 漏配那道闸真的会拦下建期(不是算完就扔)', () => {
  const body = fnBody(code('src/lib/lottery.ts'), 'createDraw', '漏配拒建');
  assert.match(body, /if \(!picked\.ok\) throw new LotteryError\(picked\.message\)/,
    '漏配时没有抛领域错 —— 退回去就是静默套错年(或者抛裸 Error 变成一句与事实无关的「服务器错误」)');
  // 拒绝理由必须是纯层那一句:各写各的话,运营会看到「页面说没配、提交后报另一套说法」。
  assert.doesNotMatch(body, /throw new LotteryError\(`本期开奖日期/, '建期自己又拼了一套拒绝理由,与表单显示的那句会分叉');
});

test('接线⑤ 建期表单调**同一个纯函数**,不许前端另写一份年份判定', () => {
  const f = 'src/app/admin/lottery-draws/LotteryDrawsClient.tsx';
  const src = code(f);
  assert.match(src, /import \{ requireYearMapping, lotteryDayOf \} from '@\/lib\/lotteryConfig'/,
    '页面没有引用纯层的判定 —— 第二来源一旦出现,守卫答不出哪一份是对的(关卡验收 F-1 的形态)');
  // 终点锚点要挑一行**滤掉注释之后仍然存在**的代码 —— 拿注释当锚点,`code()` 一滤就没了。
  const seg = regionFrom(src, 'function CreateDrawPreview', 'function mergedDrawPlays', '建期表单的解析结果预览');
  assert.match(seg, /requireYearMapping\(cfg, day\)/, '预览没有调纯层那个函数');
  assert.doesNotMatch(seg, /startAt/, '页面自己去比年界了 —— 那就是第二份判定');
  assert.doesNotMatch(seg, /yearMappings/, '同上:页面自己遍历年映射了');
  assert.match(seg, /\{m\.message\}/, '拒绝理由没有原样取纯层那一句 —— 页面与服务端会各说一套');
});

test('接线⑥ 玩家侧回退取**开奖日期**,不许再直接把 `closeAt` 喂给解析', () => {
  const src = code('src/lib/lotteryPlayerSpec.ts');
  // `[^()]*` 而不是 `[^)]*`:后者会一路吃到内层 `drawDateOrFallback(… , draw.closeAt)` 的右括号,
  // 把**正确**的写法判成违规(第一版就是这么误红的)。这里要抓的是「第三个参数直接就是某个 closeAt」。
  assert.doesNotMatch(src, /mappingOfDraw\([^()]*\.closeAt\)/,
    '玩家侧又把封盘时刻喂给年份解析了 —— 建期已按开奖日期,两边不同源的表现是「同一期在玩家页与结算判定上分属两个生肖年」,而代码不会报任何错');
  // 这两个是**同步**导出函数,`fnBody` 只认 `export async function`,所以按锚点切。
  // ⚠️ 上面那条负向断言只抓「第三个参数字面就是某个 `.closeAt`」——**抓不到「从 closeAt 派生」**
  // (证伪实测:改成 `mappingOfDraw(cfg, d.mappings, lotteryDayOf(d.closeAt))` 它照样绿)。
  // 所以真正承重的是下面两条:**逐个落点钉死喂进去的到底是哪个表达式**。
  const a = regionFrom(src, 'export function playerRecentDraws', 'export function playerDrawsPayload', '近期开奖的年份回退');
  assert.match(a, /const day = drawDateOrFallback\(d\.drawDate, d\.closeAt\)/, '近期开奖没有按该期开奖日期(空则退 closeAt)算出那一天');
  assert.match(a, /mappingOfDraw\(cfg, d\.mappings, day\)/,
    '近期开奖喂给年份解析的不是那个 `day` —— 只要它是从 closeAt 另算的,就与建期不同源了');
  const b = regionFrom(src, 'export function playerDrawsPayload', null, '当前期的年份回退');
  // 2026-09-17 改:喂进去的期次从 `draw` 变成 `shown`(当前期,没有时取排队等开盘的下一期 —— PO 2A 要显示下一期的赔率与生肖)。
  // 原断言钉的是变量名 `draw`,改名后误红;要守的「开奖日期(空则退 closeAt)」一个字没变,所以跟着改名,不放宽口径。
  assert.match(b, /const shown = draw \?\? next;/, '展示期不是「当前期,没有才取下一期」');
  assert.match(b, /mappingOfDraw\(cfg, shown\.mappings, drawDateOrFallback\(shown\.drawDate, shown\.closeAt\)\)/,
    '当前期喂给年份解析的不是「开奖日期(空则退 closeAt)」');
  assert.match(b, /mappingOfDraw\(cfg, null, lotteryDayOf\(now\)\)/, '没有当前期时应当按「今天」那一天解析,而不是把时刻传下去');
});

test('接线⑦ 玩家端近期开奖按开奖日期倒序(T15 要用同一个合并键)', () => {
  const body = fnBody(code('src/lib/lottery.ts'), 'recentSettled', '近期开奖的排序');
  assert.match(body, /orderBy: \[\{ drawDate: \{ sort: 'desc', nulls: 'last' \} \}, \{ settledAt: 'desc' \}\]/,
    '排序不是「开奖日期倒序 + 结算时刻次级」了 —— T15 要把导入历史与真实期次合并成一个列表,合并键必须是同一个;'
    + 'nulls 那一格也不能丢:回填前的存量行 drawDate 为空,Postgres 的 DESC 默认 NULLS FIRST 会把最老的几期顶到玩家眼前');
});

// ── 六′、建期弹窗点「取消」要清空(2026-09-13 T23 · 裁决 D-215)────────────────
//
// 缺陷形状:建期成功那条路是 `setOpen(false); form.resetFields(); setDrawDateTouched(false)`,
// 取消那条路只重置了「开奖日期手改过没有」那一份状态、没清表单 —— 重开弹窗时期号 / 截止时间 /
// 开奖日期还是上一次的值,而记录已经说「没手改过」,两份状态对不上;每次建期是独立的一期,
// 带着旧日期打开容易没注意就建错。点遮罩 / 按 Esc 走的也是 onCancel,所以只钉这一个落点。

/** 取出「onOk 是 create 的那个 Modal」的 onCancel 处理函数原文(按花括号配对,不按行)。锚点丢了就炸,不返回空串(纪律 ②ᵃ)。 */
export function createModalOnCancel(src: string): string {
  const okAt = src.indexOf('onOk={create}');
  assert.ok(okAt >= 0, '[建期弹窗取消] 找不到 `onOk={create}` —— 建期弹窗的提交接线改名了,守卫要跟着改锚点');
  const modalAt = src.lastIndexOf('<Modal', okAt);
  const formAt = src.indexOf('<Form', okAt);
  assert.ok(modalAt >= 0 && formAt > okAt, '[建期弹窗取消] 找不到建期弹窗的 `<Modal` 开标签或它里面的 `<Form`');
  const tag = src.slice(modalAt, formAt);
  const at = tag.indexOf('onCancel={');
  assert.ok(at >= 0, '[建期弹窗取消] 建期弹窗上没有 onCancel —— 点取消 / 遮罩 / Esc 关掉时什么都不清');
  let depth = 0;
  for (let i = at + 'onCancel='.length; i < tag.length; i++) {
    if (tag[i] === '{') depth++;
    else if (tag[i] === '}' && --depth === 0) return tag.slice(at, i + 1);
  }
  assert.fail('[建期弹窗取消] onCancel 的花括号没配上 —— 切出来的不是完整的处理函数');
}

/** 去掉块注释与行注释:写在注释里的 `form.resetFields()` 不算数。 */
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

test('建期弹窗:点「取消」必须 `form.resetFields()`,并且与「手改过开奖日期」的记录一起重置', () => {
  const handler = stripComments(createModalOnCancel(read('src/app/admin/lottery-draws/LotteryDrawsClient.tsx')));
  // `(?<![\w.])` 挡住 `voidForm.resetFields()` 这类别的表单的调用被当成命中。
  assert.match(handler, /(?<![\w.])form\.resetFields\(\)/,
    '取消后不清空:建期弹窗的 onCancel 里没有调用 form.resetFields() —— 重开弹窗会带着上一次填的期号 / 截止时间 / 开奖日期,'
    + '而「手改过开奖日期」的记录已被重置,两份状态对不上(T23 · D-215)');
  assert.match(handler, /setDrawDateTouched\(false\)/,
    '取消时没有重置「手改过开奖日期」的记录 —— 清了表单却留着「手改过」,下一次改截止时间开奖日期不再自动带出');
});

test('建期弹窗取消守卫的自检:注释里的调用不算、别的表单的调用不算', () => {
  const wrap = (body: string) => `<Modal\n open={open} onCancel={() => { ${body} }} onOk={create}\n title="建期">\n <Form form={form}>`;
  const hit = (body: string) => /(?<![\w.])form\.resetFields\(\)/.test(stripComments(createModalOnCancel(wrap(body))));
  assert.equal(hit('setOpen(false); form.resetFields(); setDrawDateTouched(false);'), true, '夹具自检:真调用必须命中');
  assert.equal(hit('setOpen(false); /* form.resetFields(); */ setDrawDateTouched(false);'), false, '块注释里的调用被当成了命中');
  assert.equal(hit('setOpen(false);\n // form.resetFields();\n setDrawDateTouched(false);'), false, '行注释里的调用被当成了命中');
  assert.equal(hit('setOpen(false); voidForm.resetFields(); setDrawDateTouched(false);'), false, '别的表单的 resetFields 被当成了命中');
});

// ── 七、fail-closed 的连带:没有年映射就一期也建不出来 ──────────────────────

test('种子给 demo 租户带一条年映射 —— 否则每个新环境都会撞一次「六合彩建不了期」', () => {
  // 建期 fail-closed 之后,`defaultLotteryConfig()` 给的空 `yearMappings` 意味着**开箱一期也建不出来**,
  // 而那看起来像功能坏了(PO 2026-09-12 裁:种子要带)。
  const seed = code('prisma/seed.ts');
  assert.match(seed, /yearMappings: demoYearMappings\(\) as object/, '种子没给 demo 租户配年映射 —— 新环境开箱建不了期');
  // ⚠️ 种子不许把「生产必须自己配」这件事掩盖掉:那句话要留在种子旁边,不是只写在交接文档里。
  const note = regionFrom(read('prisma/seed.ts'), '// 生肖 / 五行年映射', 'yearMappings: demoYearMappings', '种子里那段说明');
  assert.match(note, /生产租户必须自己/, '种子旁边没写明「生产要自己配」—— 下一个人会以为系统会自动配好');
  assert.match(note, /fail-closed,不是缺陷/, '种子旁边没写明「没配就拒建是设计内的」');
});

test('年映射的 demo 数据只有**一份**,种子与四个建期 E2E 共用', () => {
  // 各写一份的形态:种子配了本年+下一年、E2E 只配本年,于是 12 月 31 日跑 E2E 整批红,
  // 而两边代码单看都对。
  const cfg = code('src/lib/lotteryConfig.ts');
  assert.match(cfg, /export function demoYearMappings\(/, '唯一那份 demo 年映射不见了');
  assert.doesNotMatch(code('scripts/e2eFixture.ts'), /demoYearMappings|yearMappings/,
    'E2E 夹具里又长出一份年映射 —— 那就是第二来源');
  // ⚠️ 它必须住在**纯层**:`scripts/e2eFixture.ts` 顶层有「只许连测试库」的闸,
  // 种子要是从那里 import,`npm run seed` 会对开发 / 生产库直接拒绝启动。
  assert.doesNotMatch(code('prisma/seed.ts'), /from '\.\.\/scripts\//, '种子引了 scripts/ —— 那边的模块顶层有测试库闸,会把 seed 挡死');
  // 本年 + 下一年两条:少了下一年那条,12 月 31 日跑 E2E 时 closeAt 跨年会撞上闸二。
  const body = regionFrom(cfg, 'export function demoYearMappings(', '\n}', 'demo 年映射');
  assert.match(body, /\$\{y \+ 1\}-01-01/, '只配了本年 —— 年末跑 E2E 会整批红,而那与被测的东西无关');
});
