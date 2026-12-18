// 六合彩后台 T08(2026-09-13):建期截止 / 开盘按租户时区解释 · 赔率编辑器标签取生效年份。
//
// 缺陷形状:
//   ① 建期弹窗的截止 / 开盘用 antd DatePicker + `toISOString()`,**按运营电脑所在时区**解释;列表却按租户时区显示。
//      实机(betting_test,租户 UTC+8):东京的浏览器点「20:30」列表显示 19:30;纽约的浏览器显示次日 08:30,
//      连自动带出的开奖日期都错一天(`docs/campaigns/2026-09-11-六合彩修复/verify/t08/`)。
//   ② 两个赔率编辑器的五行标签读配置**顶层**的 `wuxing`(建配置时的初值),跨春节后是旧年的;
//      本期赔率的生肖号码按「今天」而不是这一期的开奖日期。
//
// ⚠️ 原「③ 整期冲正的场馆解析失败次数」一节已随「六合彩冲正」功能整体下线(2026-09-22)一并删除
// (`reverseDoneNotice` / `REVERSE_DONE_TEXT` 已从 `lotteryAdminView.ts` 移除)。
//
// 口径在纯层(`tenantWallTime` / `lotteryAdminView`),下面喂真实形状跑;源码守卫只钉接线(纪律 ②⁗)。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import { repoFiles } from './scanFiles';
import { wallToInstant, instantToWall, type WallParts } from '../src/lib/tenantWallTime';
import {
  oddsEditorLabelsForDay, templateEditorLabels, drawEditorLabels,
} from '../src/lib/lotteryAdminView';
import { yearBoundaryStartAt, zodiacNumbers } from '../src/lib/lotteryConfig';
import { WUXING_KEYS } from '../src/lib/lotteryRules';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
/** 滤掉整行注释(含 JSX 里整行的 `{/* … *\/}`):守卫要落在真用法上。 */
const code = (p: string) => read(p).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).join('\n');

const DRAWS = 'src/app/admin/lottery-draws/LotteryDrawsClient.tsx';
const CONFIG = 'src/app/admin/lottery-config/LotteryConfigTabs.tsx';
const PICKER = 'src/components/admin/TenantDateTimePicker.tsx';

const W = (year: number, month: number, day: number, hour: number, minute: number, second = 0): WallParts => ({ year, month, day, hour, minute, second });

// ── 一、换算(纯函数)──────────────────────────────────────────────────────

test('租户墙钟 → UTC:同日 / 跨日 / 跨年 / 负偏移 / 半小时偏移', () => {
  assert.equal(wallToInstant(W(2026, 10, 20, 20, 30), 480).toISOString(), '2026-10-20T12:30:00.000Z', 'UTC+8 的 20:30');
  assert.equal(wallToInstant(W(2026, 10, 21, 3, 0), 480).toISOString(), '2026-10-20T19:00:00.000Z', '跨日:租户凌晨 3 点 = UTC 前一天');
  assert.equal(wallToInstant(W(2027, 1, 1, 0, 30), 480).toISOString(), '2026-12-31T16:30:00.000Z', '跨年');
  assert.equal(wallToInstant(W(2026, 10, 20, 22, 0), -300).toISOString(), '2026-10-21T03:00:00.000Z', '负偏移:UTC-5 的晚 10 点 = UTC 次日');
  assert.equal(wallToInstant(W(2026, 10, 20, 9, 15), 330).toISOString(), '2026-10-20T03:45:00.000Z', 'UTC+5:30');
});

test('UTC → 租户墙钟:与上面互逆,跨日时日期跟着变', () => {
  assert.deepEqual(instantToWall('2026-10-20T19:00:00Z', 480), W(2026, 10, 21, 3, 0));
  assert.deepEqual(instantToWall(new Date('2026-10-21T03:00:00Z'), -300), W(2026, 10, 20, 22, 0));
  for (const tz of [-720, -300, 0, 330, 480, 540, 840]) {
    for (const iso of ['2026-02-28T23:59:59.000Z', '2026-10-20T12:30:00.000Z', '2027-01-01T00:00:00.000Z']) {
      assert.equal(wallToInstant(instantToWall(iso, tz)!, tz).toISOString(), iso, `往返不等:${iso} @ ${tz}`);
    }
  }
  assert.equal(instantToWall('不是时间', 480), null, '取不出时刻要返回 null,不许给一个假日期');
});

test('与运行环境的时区 / 夏令时无关(纽约拨快那一小时里的墙钟也一样)', () => {
  const saved = process.env.TZ;
  try {
    const seen = new Set<string>();
    const localHours = new Set<number>();
    for (const zone of ['America/New_York', 'Asia/Tokyo', 'UTC', 'Australia/Lord_Howe']) {
      process.env.TZ = zone;
      // 自检:本地时区真的换了(否则下面的「都一样」是空转)。纽约 2026-03-08 02:30 不存在,本地构造会跳到 3 点。
      localHours.add(new Date(2026, 2, 8, 2, 30).getHours() * 100 + new Date(2026, 0, 1).getTimezoneOffset());
      seen.add([
        wallToInstant(W(2026, 3, 8, 2, 30), 480).toISOString(),
        wallToInstant(W(2026, 3, 8, 2, 30), -300).toISOString(),
        wallToInstant(W(2026, 11, 1, 1, 30), -300).toISOString(),
        JSON.stringify(instantToWall('2026-03-08T07:30:00Z', -300)),
      ].join('|'));
    }
    assert.ok(localHours.size > 1, '自检失败:切换 process.env.TZ 没有改变本地时区 —— 这条用例证明不了任何事');
    assert.equal(seen.size, 1, `换了运行时区结果就变:${[...seen].join('  ≠  ')}`);
  } finally {
    if (saved === undefined) delete process.env.TZ; else process.env.TZ = saved;
  }
});

// ── 二、编辑器标签(纯函数)────────────────────────────────────────────────

const wx = (base: number) => Object.fromEntries(WUXING_KEYS.map((k, i) => [k, [base + i]]));
/** 跨春节现场:顶层(基准年)蛇年 + 五行 01~05;年映射 蛇 11~15 · 马 21~25(2026-02-17)· 羊 31~35(2027-02-06)。 */
const CROSS = {
  zodiacYear: 'SNAKE', wuxing: wx(1),
  yearMappings: [
    { startAt: yearBoundaryStartAt('2025-01-29'), zodiacYear: 'SNAKE', wuxing: wx(11) },
    { startAt: yearBoundaryStartAt('2026-02-17'), zodiacYear: 'HORSE', wuxing: wx(21) },
    { startAt: yearBoundaryStartAt('2027-02-06'), zodiacYear: 'GOAT', wuxing: wx(31) },
  ],
};

test('默认模板的标签按今天生效的那一年,不读配置顶层的五行', () => {
  const l = templateEditorLabels(CROSS, new Date('2026-09-13T04:00:00Z'));
  assert.equal(l.zodiacYear, 'HORSE');
  assert.deepEqual(l.wuxing, wx(21), '五行还是顶层(或别的年)那一套 —— 跨春节后标签是旧年的号码分组');
  assert.deepEqual(l.zodiacNumbers, zodiacNumbers('HORSE'));
  // 春节前一天(香港时间)仍是蛇年:日界按 UTC+8,不按运行环境。
  assert.equal(templateEditorLabels(CROSS, new Date('2026-02-16T15:59:00Z')).zodiacYear, 'SNAKE');
});

test('本期赔率的标签按这一期的开奖日期(空则退截止时间那一天),不是今天', () => {
  assert.equal(drawEditorLabels(CROSS, { drawDate: '2027-02-10', closeAt: '2027-02-10T12:00:00Z' }).zodiacYear, 'GOAT');
  assert.deepEqual(drawEditorLabels(CROSS, { drawDate: '2027-02-10', closeAt: '2027-02-10T12:00:00Z' }).wuxing, wx(31));
  assert.equal(drawEditorLabels(CROSS, { drawDate: null, closeAt: '2027-02-05T16:30:00Z' }).zodiacYear, 'GOAT', '存量空值:按香港 02-06 那一天');
  assert.equal(drawEditorLabels(CROSS, { drawDate: null, closeAt: '2027-02-05T15:00:00Z' }).zodiacYear, 'HORSE');
  // 与建期同一个判定:按日历日取年映射(不另写一份)。
  assert.deepEqual(oddsEditorLabelsForDay(CROSS, '2027-02-06').wuxing, wx(31));
  assert.deepEqual(oddsEditorLabelsForDay(CROSS, '2027-02-05').wuxing, wx(21));
});

// ── 四、接线(源码守卫)────────────────────────────────────────────────────

test('组件:按 useAdminTime 的租户偏移换算,不许把选择器的 dayjs 直接 toISOString', () => {
  const src = code(PICKER);
  assert.match(src, /const \{ tzOffsetMin, tzLabel \} = useAdminTime\(\)/, '组件没有读后台时区上下文 —— 显示与输入会用两把尺子');
  assert.match(src, /wallToInstant\(/, '输入方向没走纯层换算');
  assert.match(src, /instantToWall\(value, tzOffsetMin\)/, '显示方向没走纯层换算');
  assert.doesNotMatch(src, /\bd\.toISOString\(\)/, '又把浏览器本地时区的 dayjs 直接 toISOString 了 —— 那就是本单要消灭的写法');
  assert.match(src, /showNow=\{false\}/, '「此刻」按钮取浏览器本地墙钟,按租户时区一解释就不是此刻');
});

test('守卫① 建期弹窗「截止投注时间」必须用按租户时区的组件,不许裸 DatePicker', () => {
  const seg = regionFrom(code(DRAWS), 'name="closeAt"', '</Form.Item>', '建期弹窗 · 截止投注时间');
  assert.match(seg, /<TenantDateTimePicker[\s/>]/, '截止投注时间没用 TenantDateTimePicker');
  assert.doesNotMatch(seg, /<DatePicker[\s/>]/, '截止投注时间换回了裸 DatePicker —— 按运营电脑时区解释,换台电脑截止时间就漂');
});

test('守卫① 建期弹窗「开盘时间」必须用按租户时区的组件,不许裸 DatePicker', () => {
  const seg = regionFrom(code(DRAWS), 'name="openAt"', '</Form.Item>', '建期弹窗 · 开盘时间');
  assert.match(seg, /<TenantDateTimePicker[\s/>]/, '开盘时间没用 TenantDateTimePicker');
  assert.doesNotMatch(seg, /<DatePicker[\s/>]/, '开盘时间换回了裸 DatePicker —— 按运营电脑时区解释');
});

test('守卫① 豁免:「开奖日期」保持只选日期、按 UTC+8,不许换成按租户时区的组件', () => {
  // 理由:开奖日期是香港那边的**日历日**(T21 / D-198),生肖年按它解析;按租户时区解释会让
  // 同一期在 UTC−5 的租户上落到前一天 → 判成上一个生肖年。它刻意不是时刻,所以用裸 DatePicker 只选日期。
  const src = code(DRAWS);
  const seg = regionFrom(src, 'name="drawDate"', '</Form.Item>', '建期弹窗 · 开奖日期');
  assert.match(seg, /<DatePicker style=/, '开奖日期不再是只选日期的 DatePicker');
  assert.doesNotMatch(seg, /showTime|TenantDateTimePicker/, '开奖日期被改成了时刻 / 租户时区 —— 那会动 T21 定下的 UTC+8 日历日口径');
  // 整个建期弹窗里裸 DatePicker 只许剩开奖日期这一个:新加一个时刻字段照抄裸 DatePicker 会在这里红。
  const modal = regionFrom(src, 'onOk={create}', '</Modal>', '建期弹窗');
  assert.equal((modal.match(/<DatePicker[\s/>]/g) ?? []).length, 1, '建期弹窗里出现了开奖日期之外的裸 DatePicker');
  const create = regionFrom(src, 'const create = async', 'const act = async', '建期提交');
  assert.doesNotMatch(create, /toISOString\(\)|as Dayjs/, '提交时又在把 dayjs 按浏览器时区换成时刻');
});

test('守卫② 默认赔率模板的编辑器不许读配置顶层的 wuxing / zodiacNumbers', () => {
  const src = code(CONFIG);
  const seg = regionFrom(src, '<OddsEditor', '/>', '默认赔率模板编辑器');
  assert.doesNotMatch(seg, /cfg\??\.(wuxing|zodiacNumbers)/, '默认模板编辑器又读配置顶层的五行 / 生肖号码 —— 跨春节后标签是旧年的');
  assert.match(seg, /zodiacNumbers=\{labels\.zodiacNumbers\} wuxing=\{labels\.wuxing\}/, '标签没有取生效年份那一份');
  assert.match(src, /const labels = templateEditorLabels\(cfg, new Date\(\)\)/, '默认模板没按今天生效的那一年取标签');
  const tab = regionFrom(src, 'export function OddsTab', 'export function SettingsTab', '默认赔率模板 Tab');
  assert.match(tab, /本模板按基准年<b>\{zl\(cfg\.zodiacYear\)\}年<\/b>编写,建期时系统会按每期的生肖年自动对调本命肖那一档,不要手工改/,
    '模板上没标明基准年 —— 运营会以为本命肖那一档要逐年手改(D-175)');
});

test('守卫② 本期赔率的编辑器不许读配置顶层的 wuxing / zodiacNumbers', () => {
  const src = code(DRAWS);
  const seg = regionFrom(src, '<OddsEditor', '/>', '本期赔率编辑器');
  assert.doesNotMatch(seg, /cfg\??\.(wuxing|zodiacNumbers)/, '本期赔率编辑器又读配置顶层的五行 / 生肖号码');
  assert.match(seg, /zodiacNumbers=\{oddsLabels\?\.zodiacNumbers\} wuxing=\{oddsLabels\?\.wuxing\}/, '标签没有取本期那一年的那一份');
  assert.match(src, /const oddsLabels = oddsFor && cfg \? drawEditorLabels\(cfg, oddsFor\) : null/, '本期赔率没按这一期的开奖日期取标签');
});

test('守卫② 后台渲染赔率编辑器的地方只有这两处(第三处出现时要先过上面两条)', () => {
  const files = repoFiles(/^src\/.*\.tsx$/);
  assert.ok(files.includes(DRAWS) && files.includes(CONFIG), '扫描面里没有两个使用方');
  const users = files.filter((f) => /<OddsEditor[\s/>]/.test(code(f))).sort();
  assert.deepEqual(users, [CONFIG, DRAWS].sort(), '赔率编辑器多了一个使用方 —— 给它补一条「不许读顶层」守卫');
});
