import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');
import {
  inDailyWindow, inSchedule, localParts, parseHHMM, formatHHMM, scheduleText,
} from '../src/lib/promoDailyWindow';
import {
  compileGraph, decompileSpec, emptyGlobals, emptyGraph, windowScheduleText, type RuleGraph,
} from '../src/lib/promoBlocks';
import { parseRuleSpec } from '../src/lib/promoRules';
import { LIMIT_PERIOD_OPTIONS } from '../src/lib/specFieldMeta';

const TZ = 480; // UTC+8,本项目默认租户时区
/** 造一个「租户本地 <weekday> <hh:mm>」的真实时刻。 */
const at = (utcIso: string) => new Date(utcIso);

// ── 跨夜:这一批最容易写错的一条 ────────────────────────────────────────────
test('时段:跨夜(22:00→02:00)两头都要覆盖', () => {
  const w = { fromMin: 22 * 60, toMin: 2 * 60 };
  assert.equal(inDailyWindow(w, 22 * 60), true, '22:00 整该在里面');
  assert.equal(inDailyWindow(w, 23 * 60 + 59), true);
  assert.equal(inDailyWindow(w, 0), true, '午夜该在里面 —— 按大小判的话这里会是 false');
  assert.equal(inDailyWindow(w, 1 * 60 + 59), true);
  assert.equal(inDailyWindow(w, 2 * 60), false, '止是不含');
  assert.equal(inDailyWindow(w, 12 * 60), false, '中午不该在里面');
});

test('时段:不跨夜照常判,止不含', () => {
  const w = { fromMin: 9 * 60, toMin: 18 * 60 };
  assert.equal(inDailyWindow(w, 9 * 60), true);
  assert.equal(inDailyWindow(w, 17 * 60 + 59), true);
  assert.equal(inDailyWindow(w, 18 * 60), false);
  assert.equal(inDailyWindow(w, 8 * 60 + 59), false);
});

test('时段:起止相同 = 整天', () => {
  const w = { fromMin: 0, toMin: 0 };
  for (const m of [0, 1, 720, 1439]) assert.equal(inDailyWindow(w, m), true);
});

// ── 时区:日界那个 P0 的同一条判据 ──────────────────────────────────────────
test('星期按租户时区算,不是服务器 —— UTC+8 的周六凌晨在 UTC 还是周五', () => {
  // 2026-09-12 是周六。租户本地周六 01:00 = UTC 周五 17:00。
  const utc = at('2026-09-11T17:00:00Z');
  assert.equal(localParts(utc, 0).weekday, 5, '按 UTC 算是周五');
  assert.equal(localParts(utc, TZ).weekday, 6, '按租户时区算该是周六');
  assert.equal(localParts(utc, TZ).minuteOfDay, 60, '租户本地 01:00');
});

test('星期:只在周六发 —— 周五深夜不许误发,周六深夜不许漏发', () => {
  const sat = { weekdays: [6] };
  assert.equal(inSchedule(at('2026-09-11T17:00:00Z'), TZ, sat), true, '本地周六 01:00 该发');
  assert.equal(inSchedule(at('2026-09-11T15:00:00Z'), TZ, sat), false, '本地周五 23:00 不该发');
  assert.equal(inSchedule(at('2026-09-12T15:00:00Z'), TZ, sat), true, '本地周六 23:00 该发');
  assert.equal(inSchedule(at('2026-09-12T16:00:00Z'), TZ, sat), false, '本地周日 00:00 不该发');
});

// ── 没配 = 不限,这条关系到「静默停发」 ─────────────────────────────────────
test('没配时段与星期 = 恒通过(绝大多数活动是这样)', () => {
  assert.equal(inSchedule(new Date(), TZ, null), true);
  assert.equal(inSchedule(new Date(), TZ, undefined), true);
  assert.equal(inSchedule(new Date(), TZ, {}), true);
});

test('空的星期数组 = 不限,不是一天都不发', () => {
  // ⚠️ 反过来的形态:运营把勾全取消 → 活动静默停发,而他以为只是清空了一个可选项。
  assert.equal(inSchedule(at('2026-09-12T05:00:00Z'), TZ, { weekdays: [] }), true);
});

test('时段与星期同时配 —— 两个都要满足', () => {
  const s = { weekdays: [6], daily: { fromMin: 20 * 60, toMin: 23 * 60 } };
  assert.equal(inSchedule(at('2026-09-12T13:00:00Z'), TZ, s), true, '本地周六 21:00');
  assert.equal(inSchedule(at('2026-09-12T05:00:00Z'), TZ, s), false, '本地周六 13:00,时段不对');
  assert.equal(inSchedule(at('2026-09-11T13:00:00Z'), TZ, s), false, '本地周五 21:00,星期不对');
});

// ── 解析与文案 ──────────────────────────────────────────────────────────────
test('HH:MM 解析:非法值回 null,不猜 0 点', () => {
  assert.equal(parseHHMM('20:00'), 1200);
  assert.equal(parseHHMM('00:00'), 0);
  assert.equal(parseHHMM('23:59'), 1439);
  for (const bad of ['24:00', '20:60', '2000', '', 'abc', '-1:00']) {
    assert.equal(parseHHMM(bad), null, `「${bad}」不该被解析成一个时刻`);
  }
});

test('文案:跨夜必须说出「次日」', () => {
  const t = scheduleText({ daily: { fromMin: 22 * 60, toMin: 2 * 60 } });
  assert.ok(t);
  assert.match(t!, /次日/, '不点明次日的话,运营会以为自己配错了');
});

test('文案:整天不写时段,不写出「00:00 到 00:00」', () => {
  assert.equal(scheduleText({ daily: { fromMin: 0, toMin: 0 } }), null);
});

test('文案:没配就没有这句话', () => {
  assert.equal(scheduleText(null), null);
  assert.equal(scheduleText({}), null);
});

test('格式化:分钟数回到 HH:MM', () => {
  assert.equal(formatHHMM(0), '00:00');
  assert.equal(formatHHMM(1200), '20:00');
  assert.equal(formatHHMM(1439), '23:59');
});

// ── 接线:纯函数守卫不覆盖「有没有传进去」(纪律 ②⁗)────────────────────────
//
// 上面那些断言证明的是**判定对**。而「只在周六发」真正会坏的地方是另一件事:
// 执行器忘了把租户时区传进求值上下文 —— 那时判定会按平台默认算,
// 表现是活动在周五深夜误发、周六深夜漏发,**而两边代码单看都对**。
//
// 执行器有三处构建求值上下文,**逐处各钉一条**:合并成「至少有一处传了」的话,
// 漏掉其中一处照样绿,而那正是「有一条路径按错时区算」的形态(纪律 ②⁷)。
test('接线:执行器三处构建求值上下文都要带租户时区', () => {
  const src = readFileSync(join(ROOT, 'src/lib/promoExecutor.ts'), 'utf8');
  const sites = [...src.matchAll(/asOf: ev\.occurredAt/g)];
  assert.ok(sites.length >= 3, `只找到 ${sites.length} 处上下文构建 —— 守卫多半失去了锚点`);
  for (const [i, m] of sites.entries()) {
    // 时区就写在 asOf 后面那几行里;取一小段窗口逐处判。
    const seg = src.slice(m.index!, m.index! + 420);
    assert.match(seg, /tzOffsetMin:/,
      `第 ${i + 1} 处上下文没传 tzOffsetMin —— 这条路径上的「每日时段/星期」会按平台默认时区算`);
  }
});

test('接线:求值器真的调了 inSchedule,而不是只 import 了它', () => {
  const src = readFileSync(join(ROOT, 'src/lib/promoRuleEval.ts'), 'utf8');
  assert.match(src, /if \(!inSchedule\(ctx\.asOf, ctx\.tzOffsetMin/,
    '时段判定没接进选择流程 —— 配得出来、永不生效');
  assert.match(src, /out-of-schedule/, '跳过原因没登记,排查时看不出是被时段挡的');
});

// ─────────────────────────────────────────────────────────────────────────────
// 配置面(批 3 补齐)
//
// 上一轮只做了 schema + 求值器 + 回读:配置里能有这两个键、引擎会照它判、回读栏会显示,
// **而运营在积木台上点不到它**,并且更糟的一件事 —— `compileGraph` 当时只拼
// `{startsAt, endsAt}`,所以打开一条带时段的活动、点一次保存,时段就没了。
// 「配得出来但没人读」是假配置面,「读得到但配了会被吞掉」是它的镜像,一样静默。
// ─────────────────────────────────────────────────────────────────────────────

test('往返:时段 + 星期能从积木图编译出去,再原样读回来', () => {
  const g: RuleGraph = {
    ...emptyGraph(),
    blocks: [
      { id: 't', type: 'trigger.deposit', values: {}, state: 'filled', guessed: [] },
      {
        id: 'r', type: 'reward.bonus', state: 'filled', guessed: [],
        values: {
          formula: 'fixed', amountCents: '500', wageringMultiplier: 1,
          wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES', expiryDays: 7, maxConvertCents: null,
        },
      },
    ],
    globals: {
      ...emptyGlobals(),
      perUserMax: 1,
      // 跨夜 + 只在周末 —— 两条最容易被实现吃掉的形态放在同一份夹具里。
      dailyFromMin: 22 * 60, dailyToMin: 2 * 60, weekdays: [6, 0],
    },
  };
  const spec = compileGraph(g) as { window: { daily?: unknown; weekdays?: unknown } };
  assert.deepEqual(spec.window.daily, { fromMin: 1320, toMin: 120 }, '时段没进配置 —— 保存一次就丢了');
  assert.deepEqual(spec.window.weekdays, [6, 0], '星期没进配置');
  assert.equal(parseRuleSpec(spec).ok, true, '带时段的配置过不了 zod');

  const back = decompileSpec(spec);
  assert.ok(back.ok, '带时段的配置反编译不回来');
  assert.equal(back.graph.globals.dailyFromMin, 1320);
  assert.equal(back.graph.globals.dailyToMin, 120, '跨夜被「修正」成了正序 —— 夜场活动配不出来');
  assert.deepEqual(back.graph.globals.weekdays, [6, 0]);
});

test('没配时段就不许往配置里写这两个键(内容指纹不许凭空漂)', () => {
  const g: RuleGraph = {
    ...emptyGraph(),
    blocks: [
      { id: 't', type: 'trigger.deposit', values: {}, state: 'filled', guessed: [] },
      {
        id: 'r', type: 'reward.bonus', state: 'filled', guessed: [],
        values: {
          formula: 'fixed', amountCents: '500', wageringMultiplier: 1,
          wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES', expiryDays: 7, maxConvertCents: null,
        },
      },
    ],
    globals: { ...emptyGlobals(), perUserMax: 1 },
  };
  const w = (compileGraph(g) as { window: Record<string, unknown> }).window;
  assert.equal('daily' in w, false, '没配时段却写了 daily 键 —— 存量活动的 contentHash 会整批变一次');
  assert.equal('weekdays' in w, false, '没配星期却写了 weekdays 键');
  // 空数组同理:判定侧视为不限,但写进去就是一次无意义的指纹变动。
  const g2 = { ...g, globals: { ...g.globals, weekdays: [] as const } };
  assert.equal('weekdays' in (compileGraph(g2) as { window: Record<string, unknown> }).window, false);
});

test('底栏那句话与玩家/回读同一个措辞来源', () => {
  const gl = { ...emptyGlobals(), dailyFromMin: 22 * 60, dailyToMin: 2 * 60, weekdays: [6] as const };
  assert.equal(windowScheduleText(gl), scheduleText({ daily: { fromMin: 1320, toMin: 120 }, weekdays: [6] }),
    '底栏自己拼了一句 —— 同一条活动会在三个地方说三种时间');
  assert.match(windowScheduleText(gl)!, /当天 00:00 到 02:00、22:00 到 24:00/, '有限定星期时必须说清当天两段，不承诺次日资格');
  assert.equal(windowScheduleText(emptyGlobals()), null, '什么都没配却说出了一句时段');
});

// ── 接线(②⁗:纯层写对了、界面没接,故障形态一模一样)──────────────────────
test('接线:活动设置里真的有时段与星期两个入口,且各自写回底栏', () => {
  const src = readFileSync(join(ROOT, 'src/app/admin/promo-rules/PromoBuilder.tsx'), 'utf8');
  // 逐项各钉一条(②⁷):合成「文件里出现过 TimePicker」的话,删掉星期那一项照样绿。
  assert.match(src, /globals: \{ dailyFromMin:/, '「起」时间没有写回底栏 —— 选了不生效');
  assert.match(src, /globals: \{ dailyToMin:/, '「止」时间没有写回底栏');
  assert.match(src, /globals: \{ weekdays:/, '星期没有写回底栏');
  // **两个独立选择器,不许换成区间选择器** —— 区间会把「止」限制在「起」之后,
  // 而跨夜(夜场加成)正是这一项最常见的用法,换过去就再也配不出来,且没有任何报错。
  assert.doesNotMatch(src, /TimePicker\.RangePicker/,
    '时段换成了区间选择器 —— 跨夜(22:00→02:00)从此配不出来');
});

test('接线:限领周期的档位从事实源取,界面不许再手抄一份', () => {
  const src = readFileSync(join(ROOT, 'src/app/admin/promo-rules/PromoBuilder.tsx'), 'utf8');
  assert.match(src, /options=\{LIMIT_PERIOD_OPTIONS\.map/,
    '限领周期的下拉又手抄了一份档位 —— 手抄那版停在三档,「每月」运营点不到,'
    + '而 AI 配出来的月在这个下拉里显示成裸 month');
  // 证据:事实源确实比手抄那版多一档,所以这条守卫守的是真实差异,不是形式。
  assert.ok(LIMIT_PERIOD_OPTIONS.some((o) => o.value === 'month'), '事实源里没有「每月」,这条守卫在空转');
});


test('周末夜场在站点周一零点截止，不沿用周日资格', () => {
  const s = { weekdays: [0, 6], daily: { fromMin: 1320, toMin: 120 } };
  assert.equal(inSchedule(at('2026-09-13T23:59:00+08:00'), TZ, s), true);
  assert.equal(inSchedule(at('2026-09-14T00:00:00+08:00'), TZ, s), false);
  assert.equal(inSchedule(at('2026-09-14T01:59:00+08:00'), TZ, s), false);
  assert.match(scheduleText(s)!, /当天 00:00 到 02:00、22:00 到 24:00/);
});
