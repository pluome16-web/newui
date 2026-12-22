import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { windowDays, windowFromDays } from '../src/lib/promoWindowDays';
import { previousPeriodTz, periodBoundsOfKey } from '../src/lib/cashbackPeriods';
import { windowEnded, windowNotStarted, parseRuleSpec, type RuleSpec } from '../src/lib/promoRules';
import { sgEndShownAt } from '../src/lib/singaporeTime';
import { windowLabel } from '../src/app/(promo)/promotions/PromotionsClient';
import { v2OfferWindowLabel, v2OfferWindowText, v2OfferEndText } from '../src/components/v2/pages/offers/offersView';
import { graphSummary, emptyGraph } from '../src/lib/promoBlocks';
import { readbackSpec, type ReadbackSpec } from '../src/lib/specReadback';
import { applicationWindowRefusal } from '../src/lib/promoApplicationExec';
import { DEGRADED_OF } from '../src/lib/cronDegraded';
import { emptySweepExecSummary } from '../src/lib/promoSweepExecutor';
import { regionFrom } from './sliceAt';

// X21 · 活动起止日按租户时区存 + 周期结算只发整期在活动内(PRD `docs/prd/2026-12-22-promo-window-tenant-days.md`)。
//
// 这一份钉三件事:① 「存」只有一对纯函数(`windowFromDays` / `windowDays`),往返恒等、值逐字可预期(§3.1 / §4 第 1、2 条);
// ② 新存法下首尾两期的结论(结束一侧:最后一期发、下一期不发 —— 判定代码没动,靠的就是存法)(§4 第 3 条的纯函数侧);
// ③ 「显示」一律走这对函数(积木台右栏 / 回读卡 / 申请拒绝运营文案 / 玩家两页的减 1ms)(§3.4)。
// 真库那一半在 `scripts/e2e-promo-sweep-executor.ts` ⑧。

const DAY = 86_400_000;
const OFFSETS = [-720, -300, 0, 330, 480, 840];

/** 夹具 spec:只有时间窗在变。 */
function specWith(window: { startsAt: string | null; endsAt: string | null }, period: 'DAILY' | 'WEEKLY' | 'MONTHLY' = 'DAILY'): RuleSpec {
  const parsed = parseRuleSpec({
    trigger: { kind: 'sweep', population: 'netLoss', period },
    window,
    conditions: [],
    actions: [{ type: 'creditCash', amount: { kind: 'percentOf', of: 'event.usdCents', percent: 10, capCents: '1000000' }, params: {} }],
    limits: {},
    budgetRef: { kind: 'rule', mode: 'strict' },
  });
  assert.ok(parsed.ok, `夹具 spec 解析失败:${JSON.stringify(parsed)}`);
  return parsed.spec;
}

// ── ① 存 ─────────────────────────────────────────────────────────────────

test('§4 第 1 条的值:选「12/09 – 12/31」→ +480 存 12-08T16:00Z / 12-31T16:00Z,0 存 12-09T00:00Z / 2027-01-01T00:00Z', () => {
  const days = { startDay: '2026-12-09', endDay: '2026-12-31' };
  assert.deepEqual(windowFromDays(days, 480), { startsAt: '2026-12-08T16:00:00.000Z', endsAt: '2026-12-31T16:00:00.000Z' });
  assert.deepEqual(windowFromDays(days, 0), { startsAt: '2026-12-09T00:00:00.000Z', endsAt: '2027-01-01T00:00:00.000Z' });
  assert.deepEqual(windowFromDays(days, -300), { startsAt: '2026-12-09T05:00:00.000Z', endsAt: '2027-01-01T05:00:00.000Z' });
  // 空 = 不限
  assert.deepEqual(windowFromDays({ startDay: null, endDay: null }, 480), { startsAt: null, endsAt: null });
  assert.deepEqual(windowFromDays({ startDay: '2026-12-09', endDay: null }, 480), { startsAt: '2026-12-08T16:00:00.000Z', endsAt: null });
});

test('结束 = 结束日**次日** 00:00(不是当天 23:59:59.999)—— 改回 endOf 式会在这里红', () => {
  for (const tz of OFFSETS) {
    const w = windowFromDays({ startDay: '2026-12-09', endDay: '2026-12-31' }, tz);
    const next = windowFromDays({ startDay: '2027-01-01', endDay: null }, tz).startsAt;
    assert.equal(w.endsAt, next, `tz=${tz}:结束时刻不是结束日次日 00:00(${w.endsAt} ≠ ${next})`);
  }
});

test('§4 第 2 条:往返恒等 —— 偏移 −720…+840 × 月末 / 年末 / 闰日 / 普通日', () => {
  const days = ['2026-01-31', '2026-02-28', '2028-02-29', '2026-03-01', '2026-04-30', '2026-12-31', '2027-01-01', '2026-06-15', '2026-12-09'];
  let n = 0;
  for (const tz of [...OFFSETS, -60, 60, 345, 525, 765]) {
    for (const a of days) {
      for (const b of days) {
        const d = { startDay: a, endDay: b };
        assert.deepEqual(windowDays(windowFromDays(d, tz), tz), d, `往返不恒等:tz=${tz} ${a} ~ ${b}`);
        n += 1;
      }
    }
    assert.deepEqual(windowDays(windowFromDays({ startDay: null, endDay: null }, tz), tz), { startDay: null, endDay: null });
  }
  assert.ok(n >= 800, `往返样本太少:${n}`);
});

test('不是真实日期的输入 → 不存(null),不悄悄挪到相邻一天', () => {
  assert.deepEqual(windowFromDays({ startDay: '2026-02-30', endDay: '2026-13-01' }, 480), { startsAt: null, endsAt: null });
  assert.deepEqual(windowFromDays({ startDay: 'x', endDay: '' }, 0), { startsAt: null, endsAt: null });
});

test('旧草稿(当天 23:59:59.999)按 windowDays 仍显示成同一天(PRD §-1 Q6:不迁移,看起来对)', () => {
  assert.deepEqual(windowDays({ startsAt: '2026-12-08T16:00:00.000Z', endsAt: '2026-12-31T15:59:59.999Z' }, 480),
    { startDay: '2026-12-09', endDay: '2026-12-31' });
  assert.deepEqual(windowDays({ startsAt: 'not-a-date', endsAt: null }, 480), { startDay: null, endDay: null });
});

// ── ② 新存法下首尾两期(纯函数侧;真库见 e2e ⑧)────────────────────────────

test('§4 第 3 条(纯函数侧):新存法下「运营以为的最后一期」在期内、下一期不在 —— 日 / 周(止于周日)/ 月 × 多偏移', () => {
  for (const tz of OFFSETS) {
    const cases: Array<[string, 'DAILY' | 'WEEKLY' | 'MONTHLY', { startDay: string; endDay: string }, string, string]> = [
      ['日', 'DAILY', { startDay: '2026-12-09', endDay: '2026-12-31' }, 'D:2026-12-31', 'D:2027-01-01'],
      ['周', 'WEEKLY', { startDay: '2026-12-07', endDay: '2026-12-27' }, 'W:2026-12-21~2026-12-27', 'W:2026-12-28~2027-01-03'],
      ['月', 'MONTHLY', { startDay: '2026-12-01', endDay: '2026-12-31' }, 'M:2026-12', 'M:2027-01'],
      ['月(闰年二月)', 'MONTHLY', { startDay: '2028-02-01', endDay: '2028-02-29' }, 'M:2028-02', 'M:2028-03'],
    ];
    for (const [label, period, days, lastKey, nextKey] of cases) {
      const spec = specWith(windowFromDays(days, tz), period);
      const inside = (key: string) => {
        const b = periodBoundsOfKey(key, tz)!;
        return !windowNotStarted(spec, b.start) && !windowEnded(spec, b.end);
      };
      assert.equal(inside(lastKey), true, `${label} tz=${tz}:运营以为的最后一期 ${lastKey} 不在期内 —— 最后一期会不发`);
      assert.equal(inside(nextKey), false, `${label} tz=${tz}:最后一期的下一期 ${nextKey} 也在期内 —— 会多发`);
    }
  }
});

// ── ③ 显示 ───────────────────────────────────────────────────────────────

test('积木台右栏「时间」按租户时区切日(结束减 1ms)—— 同一份存值在 +480 / 0 下显示各自租户的日子', () => {
  const g = emptyGraph();
  g.globals = { ...g.globals, ...windowFromDays({ startDay: '2026-12-09', endDay: '2026-12-31' }, 480) };
  const line = (tz: number) => graphSummary(g, tz).find((l) => l.key === 'window')!.text;
  assert.equal(line(480), '2026-12-09 到 2026-12-31', '+480 租户看到的不是运营选的那两天');
  // 同一份存值在 0 时区租户上就是 12/08 16:00 – 12/31 16:00 → 12-08 到 12-31(证明真的按 tz 切,不是截 ISO 串)
  assert.equal(line(0), '2026-12-08 到 2026-12-31');
  g.globals = { ...g.globals, startsAt: null, endsAt: null };
  assert.equal(line(480), '立即生效 到 不自动结束');
});

test('回读卡「开始 / 结束时间」按租户时区切日(结束减 1ms),坏值原样显示、空值「不限」', () => {
  const base = { trigger: { kind: 'event', event: 'deposit.credited' }, conditions: [], actions: [], limits: {}, budgetRef: { kind: 'rule', mode: 'strict' } };
  const win = (w: { startsAt: string | null; endsAt: string | null }, tz: number) =>
    readbackSpec({ ...base, window: w } as unknown as ReadbackSpec, tz).find((b) => b.key === 'window')!.lines.map((l) => `${l.label}:${l.value}`);
  const stored = windowFromDays({ startDay: '2026-12-09', endDay: '2026-12-31' }, 480);
  assert.deepEqual(win(stored, 480), ['开始时间:2026-12-09', '结束时间:2026-12-31']);
  assert.deepEqual(win({ startsAt: null, endsAt: null }, 480), ['开始时间:不限', '结束时间:不限']);
  assert.deepEqual(win({ startsAt: 'bad', endsAt: null }, 480), ['开始时间:bad', '结束时间:不限']);
});

test('§4「运营文案日期」:选 12/09 – 12/31,最后一期之后那一期 →「活动已于 2026-12-31 结束」;开始之前那一期 →「活动于 2026-12-09 开始」(+480 / 0)', () => {
  for (const tz of [480, 0]) {
    const spec = specWith(windowFromDays({ startDay: '2026-12-09', endDay: '2026-12-31' }, tz));
    assert.equal(applicationWindowRefusal(spec, 'D:2027-01-01', tz),
      '活动已于 2026-12-31 结束,这一期(2027-01-01)不在活动时间内,不发放', `tz=${tz}:结束日显示成了次日(直接对 endsAt 切日)`);
    assert.equal(applicationWindowRefusal(spec, 'D:2026-12-08', tz),
      '活动于 2026-12-09 开始,这一期(2026-12-08)在活动开始之前,不在活动时间内,不发放');
    assert.equal(applicationWindowRefusal(spec, 'D:2026-12-31', tz), null, `tz=${tz}:最后一天那一期被拒了`);
    assert.equal(applicationWindowRefusal(spec, 'D:2026-12-09', tz), null, `tz=${tz}:开始日那一期被拒了`);
  }
  // 周:周三开始的那一周 → 拒(开始一侧按起点);下一周 → 放
  const w = specWith(windowFromDays({ startDay: '2026-12-09', endDay: null }, 480), 'WEEKLY');
  assert.match(applicationWindowRefusal(w, 'W:2026-12-07~2026-12-13', 480) ?? '', /活动于 2026-12-09 开始/);
  assert.equal(applicationWindowRefusal(w, 'W:2026-12-14~2026-12-20', 480), null);
});

test('玩家截止显示:结束时刻减 1ms 再切日 —— +8 租户选 12/31 结束 → 旧页「截止 2026/12/31」、/v2「至 2026/12/31 23:59」', () => {
  const w = windowFromDays({ startDay: '2026-12-09', endDay: '2026-12-31' }, 480);
  const end = new Date(w.endsAt!);
  const start = new Date(w.startsAt!);
  assert.equal(sgEndShownAt(end).getTime(), end.getTime() - 1, 'sgEndShownAt 不是「减 1 毫秒」');
  assert.equal(windowLabel({ endsAt: w.endsAt }), '截止 2026/12/31', '旧活动页截止日显示成了次日');
  assert.equal(v2OfferWindowText(start, end), '2026/12/09-2026/12/31', '/v2 卡面结束日显示成了次日');
  assert.equal(v2OfferWindowLabel(start, end), '2026/12/09 00:00 至 2026/12/31 23:59(新加坡时间)');
  assert.equal(v2OfferEndText(end), '截止 2026/12/31 23:59');
  // 旧草稿(23:59:59.999)减 1ms 仍是同一天同一分钟 —— 显示不变
  assert.equal(windowLabel({ endsAt: '2026-12-31T15:59:59.999Z' }), '截止 2026/12/31');
  assert.equal(v2OfferEndText(new Date('2026-12-31T15:59:59.999Z')), '截止 2026/12/31 23:59');
});

// ── ④ 汇总计数与降级判据(§3.5)────────────────────────────────────────────

test('outsideWindow:定时结算汇总里有这个数(初值 0),且**不进** DEGRADED_OF —— 时间窗跳过是正常态,不许标黄', () => {
  const s = emptySweepExecSummary();
  assert.equal(s.outsideWindow, 0);
  const verdict = DEGRADED_OF['promo-sweep-settle']({ ...s, outsideWindow: 37 } as unknown as Record<string, unknown>);
  assert.equal(verdict, null, `只有 outsideWindow > 0 时服务状况页标黄了:${verdict}`);
  // 反方向:判据本身还活着(failed > 0 仍黄),上面那个 null 不是因为判据坏了
  assert.notEqual(DEGRADED_OF['promo-sweep-settle']({ ...s, failed: 1 } as unknown as Record<string, unknown>), null);
});

// ── ⑤ 接线(源码守卫:滤注释、按函数定位)──────────────────────────────────────

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const code = (src: string) => src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).join('\n');

test('积木台设置弹窗:选择器经 windowDays 回显、经 windowFromDays 存,时区取 useAdminTime;不再有 startOf / endOf 存时刻', () => {
  const src = code(read('src/app/admin/promo-rules/PromoBuilder.tsx'));
  const modal = regionFrom(src, 'function SettingsModal(', '\n}\n', '设置弹窗');
  assert.match(modal, /windowDays\(g, tzOffsetMin\)/, '选择器回显没有走 windowDays');
  assert.match(modal, /globals: windowFromDays\(\{/, '选择器 onChange 没有经 windowFromDays 存');
  assert.doesNotMatch(src, /\.(startOf|endOf)\('day'\)/, '积木台仍在用浏览器本地时区的 startOf / endOf(\'day\') 产生时刻');
  assert.doesNotMatch(src, /(startsAt|endsAt)\s*\?\s*graph\.globals\.(startsAt|endsAt)\.slice\(0,\s*10\)/, '底栏仍按 UTC 截 ISO 串切日');
  assert.match(src, /const \{ tzOffsetMin \} = useAdminTime\(\);/, '积木台没从 useAdminTime 取租户时区');
  assert.match(src, /windowDays\(graph\.globals, tzOffsetMin\)\.startDay/, '底栏「开始」没走 windowDays');
  assert.match(src, /windowDays\(graph\.globals, tzOffsetMin\)\.endDay/, '底栏「结束」没走 windowDays');
  // 周 / 月结算提示(PRD §3.1 原句)
  assert.match(modal, /每周 \/ 每月结算的活动,只发整期都在活动时间内的那几期;建议从周一 \/ 每月 1 日开始,否则第一期不发。/);
  assert.match(modal, /sweepPeriod === 'WEEKLY' \|\| sweepPeriod === 'MONTHLY'/, '提示不是只在周 / 月结算时出');
});

test('玩家两页的截止显示只经 singaporeTime.sgEndShownAt 减 1ms —— 不各写一句', () => {
  const legacy = code(read('src/app/(promo)/promotions/PromotionsClient.tsx'));
  const v2 = code(read('src/components/v2/pages/offers/offersView.ts'));
  assert.match(legacy, /sgDay\(sgEndShownAt\(new Date\(p\.endsAt\)\)\)/, '旧活动页截止日没经 sgEndShownAt');
  for (const [name, src] of [['旧活动页', legacy], ['/v2 offersView', v2]] as const) {
    assert.doesNotMatch(src, /getTime\(\)\s*-\s*1\b/, `${name} 自己写了减 1ms —— 应只在 singaporeTime 里有一份`);
  }
  // /v2 结束一侧的四处显示都经它
  assert.equal((v2.match(/sgEndShownAt\(endsAt\)/g) ?? []).length, 4, '/v2 结束一侧不是四处都经 sgEndShownAt');
});

test('后台活动列表「已到期」显示的日子走 windowDays 的 endDay;是否到期仍按绝对时刻', () => {
  const src = code(read('src/app/admin/promo-rules/PromoRulesClient.tsx'));
  assert.match(src, /windowDays\(\{ startsAt: null, endsAt: exp \}, T\.tzOffsetMin\)\.endDay/, '「已到期」提示里的日期没走 windowDays');
  assert.match(regionFrom(src, 'function expiredAt(', '\n}\n', '到期判定'), /new Date\(e\)\.getTime\(\) < Date\.now\(\)/, '到期判定不再按绝对时刻');
});

test('积木台右栏 / 回读卡 / AI 确认清单的调用点都传了租户时区(不许忘传)', () => {
  assert.match(code(read('src/app/admin/promo-rules/BuilderRail.tsx')), /graphSummary\(graph, tzOffsetMin\)/);
  assert.match(code(read('src/app/admin/promo-rules/SpecReadback.tsx')), /readbackSpec\(spec, tzOffsetMin\)/);
  assert.match(code(read('src/app/admin/promo-rules/AiBar.tsx')), /tzOffsetMin,\n/);
  // 纯层:切日只经 windowDays,不再截 ISO 串
  const blocks = code(read('src/lib/promoBlocks.ts'));
  assert.doesNotMatch(blocks, /(startsAt|endsAt)\.slice\(0,\s*10\)/, 'promoBlocks 仍按 UTC 截 ISO 串显示起止');
  const rb = code(read('src/lib/specReadback.ts'));
  assert.match(rb, /windowDays\(spec\.window, tzOffsetMin\)/);
});

test('promoWindowDays 是纯层:无 server-only、不 import prisma,换算只经 tenantWallTime / tenantDayKey', () => {
  const src = read('src/lib/promoWindowDays.ts');
  assert.doesNotMatch(code(src), /server-only|from '\.\/prisma'/);
  assert.match(src, /import \{ wallToInstant \} from '\.\/tenantWallTime';/);
  assert.match(src, /import \{ tenantDayKey \} from '\.\/cashbackPeriods';/);
  // 不另写偏移算术:文件里不出现 tzOffsetMin * 60_000 这种手写平移
  assert.doesNotMatch(code(src), /tzOffsetMin\s*\*\s*60/, 'promoWindowDays 自己写了偏移算术');
});

// 夹具自检:日期从同一个周期对象派生,不随 Date.now() 漂。
test('夹具自检:periodBoundsOfKey 与 previousPeriodTz 对 §4 探测的期键往返一致', () => {
  for (const tz of [480, 0]) {
    for (const key of ['D:2026-12-31', 'W:2026-12-21~2026-12-27', 'M:2026-12']) {
      const b = periodBoundsOfKey(key, tz)!;
      const period = key.startsWith('D') ? 'DAILY' : key.startsWith('W') ? 'WEEKLY' : 'MONTHLY';
      assert.equal(previousPeriodTz(period, new Date(b.end.getTime() + DAY / 24), tz).key, key);
    }
  }
});
