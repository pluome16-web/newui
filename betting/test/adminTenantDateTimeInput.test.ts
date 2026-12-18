// 后台「日期 + 时刻」输入按租户时区(T26,2026-09-13):提现「链下付款」的付款时间 + 全后台守卫。
//
// 缺陷形状:「标记已付 → 链下付款」的付款时间是裸 antd `DatePicker showTime` + `toISOString()`,
// **按运营电脑所在时区**解释,而详情抽屉按租户时区显示。实机(betting_test,租户 UTC+8,同一个「2026-09-10 20:30」):
// 东京的浏览器落库 11:30Z、详情显示 19:30;纽约的浏览器落库次日 00:30Z、显示 09-11 08:30;上海(对照)12:30Z / 20:30
// (`docs/campaigns/2026-09-11-六合彩修复/verify/t26/`)。T08 修过六合彩建期的同一个问题,这是后台最后一处。
//
// 口径在纯层(`tenantWallTime.futureWallLimits`),下面喂真实形状跑;源码守卫钉接线(纪律 ②⁗)与全后台不许回来(三、)。
// 换算本身(`wallToInstant` / `instantToWall`)的单测在 `test/lotteryAdminTzInput.test.ts`,不在这里重抄。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import { repoFiles } from './scanFiles';
import { futureWallLimits } from '../src/lib/tenantWallTime';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
/** 滤掉整行注释(含 JSX 里整行的 `{/* … *\/}`):接线守卫要落在真用法上。 */
const code = (p: string) => read(p).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).join('\n');

const WITHDRAWALS = 'src/app/admin/withdrawals/WithdrawalsManager.tsx';
const PICKER = 'src/components/admin/TenantDateTimePicker.tsx';
const LOTTERY_DRAWS = 'src/app/admin/lottery-draws/LotteryDrawsClient.tsx';

const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

// ── 一、「不能选未来」按租户墙钟(纯函数)─────────────────────────────────

test('未来判定按租户墙钟:租户已经过了午夜,「今天」就是租户的今天', () => {
  // 此刻 2026-09-13T14:30:45Z = 租户(UTC+8)09-13 22:30:45
  const now = Date.parse('2026-09-13T14:30:45Z');
  const tomorrow = futureWallLimits({ year: 2026, month: 9, day: 14 }, 480, now);
  assert.equal(tomorrow.dayDisabled, true, '租户的明天整天都该禁');
  assert.deepEqual(tomorrow.hours(), range(0, 23));
  assert.deepEqual(tomorrow.minutes(0), range(0, 59));
  const today = futureWallLimits({ year: 2026, month: 9, day: 13 }, 480, now);
  assert.equal(today.dayDisabled, false, '租户的今天不能整天禁 —— 今天早些时候的付款要能填');
  assert.deepEqual(today.hours(), [23], '今天只禁此刻之后的小时');
  assert.deepEqual(today.minutes(21), [], '此刻之前的小时,分钟一格不禁');
  assert.deepEqual(today.minutes(22), range(31, 59));
  assert.deepEqual(today.seconds(22, 29), []);
  assert.deepEqual(today.seconds(22, 30), range(46, 59));
  assert.deepEqual(today.seconds(22, 31), range(0, 59));
  const yesterday = futureWallLimits({ year: 2026, month: 9, day: 12 }, 480, now);
  assert.equal(yesterday.dayDisabled, false);
  assert.deepEqual([yesterday.hours(), yesterday.minutes(23), yesterday.seconds(23, 59)], [[], [], []], '过去的日子一格都不许禁');
});

test('未来判定跨日:同一个此刻,UTC+8 的租户已是 09-14,UTC−5 的租户还在 09-13', () => {
  const now = Date.parse('2026-09-13T20:00:00Z'); // UTC+8 → 09-14 04:00;UTC−5 → 09-13 15:00
  assert.equal(futureWallLimits({ year: 2026, month: 9, day: 14 }, 480, now).dayDisabled, false, 'UTC+8 的租户今天是 09-14,不许禁');
  assert.deepEqual(futureWallLimits({ year: 2026, month: 9, day: 14 }, 480, now).hours(), range(5, 23));
  assert.equal(futureWallLimits({ year: 2026, month: 9, day: 14 }, -300, now).dayDisabled, true, 'UTC−5 的租户 09-14 还没到');
  assert.equal(futureWallLimits({ year: 2027, month: 1, day: 1 }, 480, Date.parse('2026-12-31T16:00:00Z')).dayDisabled, false, '跨年:租户那边已经是元旦');
});

test('未来判定与运行环境的时区无关', () => {
  const saved = process.env.TZ;
  try {
    const seen = new Set<string>();
    const offsets = new Set<number>();
    for (const zone of ['America/New_York', 'Asia/Tokyo', 'UTC', 'Pacific/Kiritimati']) {
      process.env.TZ = zone;
      offsets.add(new Date(2026, 8, 13).getTimezoneOffset());
      const now = Date.parse('2026-09-13T20:00:00Z');
      seen.add(JSON.stringify([14, 13].map((day) => {
        const l = futureWallLimits({ year: 2026, month: 9, day }, 480, now);
        return [l.dayDisabled, l.hours(), l.minutes(4), l.seconds(4, 0)];
      })));
    }
    assert.ok(offsets.size > 1, '自检失败:切换 process.env.TZ 没有改变本地时区 —— 这条用例证明不了任何事');
    assert.equal(seen.size, 1, `换了运行时区结果就变:${[...seen].join('  ≠  ')}`);
  } finally {
    if (saved === undefined) delete process.env.TZ; else process.env.TZ = saved;
  }
});

// ── 二、接线(源码守卫)────────────────────────────────────────────────────

test('组件:disableFuture 按租户偏移判,不许拿浏览器本地 dayjs 和 Date.now() 直接比', () => {
  const src = code(PICKER);
  assert.match(src, /disableFuture\?: boolean;/, '组件没有 disableFuture 这个可选参数');
  assert.match(src, /disabledDate=\{disableFuture \? \(d: Dayjs\) => futureWallLimits\(partsOf\(d\), tzOffsetMin, Date\.now\(\)\)\.dayDisabled : undefined\}/,
    '「未来的日子不可选」没按租户墙钟判(或不传 disableFuture 时不再是 undefined)');
  assert.match(src, /disabledTime=\{disableFuture\s*\?/, '「今天晚于此刻的时刻不可选」没接上');
  assert.match(src, /return \{ disabledHours: lim\.hours, disabledMinutes: lim\.minutes, disabledSeconds: lim\.seconds \}/, 'disabledTime 没把纯层算出的三组交给选择器');
  assert.doesNotMatch(src, /\.valueOf\(\)/, '又在拿浏览器本地时区的 dayjs 的时刻比 —— 换台电脑「今天」的边界就挪');
});

test('组件:不传 disableFuture 时 T08 两处行为不变(截止 / 开盘本来就要选未来)', () => {
  const src = code(LOTTERY_DRAWS);
  const uses = src.match(/<TenantDateTimePicker[^>]*\/>/g) ?? [];
  // 2026-09-24:「修改期次」弹窗(官方延期)也有截止 / 开盘两格,同样要选未来 —— 两处弹窗共 4 处。
  assert.equal(uses.length, 4, `建期 + 修改期次两个弹窗里 TenantDateTimePicker 应恰好四处,实际 ${uses.length}`);
  for (const u of uses) assert.doesNotMatch(u, /disableFuture/, `建期 / 修改期次弹窗被加了「不能选未来」:${u} —— 截止 / 开盘选不了未来就建不了期、延不了期`);
});

test('提现「链下付款」付款时间:用按租户时区的组件并禁选未来,不许裸 DatePicker', () => {
  const seg = regionFrom(code(WITHDRAWALS), 'name="paidAt"', '</Form.Item>', '标记已付 · 付款时间');
  assert.match(seg, /<TenantDateTimePicker[^>]*\bdisableFuture\b[^>]*\/>/, '付款时间没用 TenantDateTimePicker disableFuture');
  assert.doesNotMatch(seg, /<DatePicker[\s/>.]/, '付款时间换回了裸 DatePicker —— 按运营电脑时区解释,换台电脑付款时间就差几个小时');
  assert.doesNotMatch(seg, /Date\.now\(\)/, '付款时间又在页面里拿浏览器本地时间判「未来」');
  const label = regionFrom(code(WITHDRAWALS), '<Form.Item label={`付款时间', 'name="paidAt"', '标记已付 · 付款时间标签');
  assert.match(label, /\$\{T\.tzLabel\}/, '付款时间的标签没带租户时区 —— 运营不知道按哪个钟填');
});

test('提现「链下付款」提交:付款时间原样交出 ISO 串,不再 toISOString', () => {
  const src = code(WITHDRAWALS);
  assert.match(src, /paidAt\?: string; payer\?: string;/, '表单值类型里付款时间不是字符串了');
  const submit = regionFrom(src, 'const proof: ManualPayoutProof', "body = { action: 'payout-dispute-mark-paid'", '标记已付 · 组装证明');
  assert.match(submit, /paidAt: v\.paidAt \?\? ''/, '付款时间没原样交给接口');
  assert.doesNotMatch(submit, /toISOString\(\)/, '提交时又在把浏览器本地时区的值换成时刻');
});

// ── 三、全后台:「日期 + 时刻」不许用裸 antd 选择器 ───────────────────────────
//
// 只选日期的 DatePicker / RangePicker(开奖日期、年界、报表日期)不受限 —— 那些是日历日,不是时刻。
// ProComponents 的 ProFormDateTimePicker / ProFormDateTimeRangePicker 本身就是「日期 + 时刻」且同样按浏览器时区,
// 目前零处,一并不许出现(不然这条守卫换个组件名就绕过去了)。

const SCAN = /^src\/(app\/admin|app\/platform|components\/admin)\/.*\.tsx$/;

/** 去掉注释,**保留换行**(报错要给真实行号)。行注释只认前面不是 `:` 的 `//`,别把字符串里的 URL 吃掉。 */
export function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .split('\n').map((l) => l.replace(/(^|[^:'"`])\/\/.*$/, '$1')).join('\n');
}

/** 找出「日期 + 时刻」的裸 antd / ProComponents 选择器:返回 `文件:行 · 片段`。 */
export function bareDateTimePickers(file: string, src: string): string[] {
  const s = stripComments(src);
  const hits: string[] = [];
  const re = /<(DatePicker(?:\.RangePicker)?|RangePicker|ProFormDateTimePicker|ProFormDateTimeRangePicker)(?=[\s/>])/g;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    // 取整个开标签:从 `<` 走到深度 0 的 `>`(属性里的 `{…}` 可以含 `=>` 与 `>`)。
    let depth = 0; let end = m.index;
    for (let i = m.index + 1; i < s.length; i++) {
      const ch = s[i];
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
      else if (ch === '>' && depth === 0) { end = i; break; }
    }
    const tag = s.slice(m.index, end + 1);
    if (m[1].startsWith('ProFormDateTime') || /\bshowTime\b/.test(tag)) {
      const line = s.slice(0, m.index).split('\n').length;
      hits.push(`${file}:${line} · ${tag.replace(/\s+/g, ' ').slice(0, 80)}`);
    }
  }
  return hits;
}

test('全后台守卫的判定:showTime 的裸选择器会红,只选日期 / 注释里 / 组件自己不红', () => {
  assert.equal(bareDateTimePickers('x.tsx', '<DatePicker showTime style={{ width: 1 }} />').length, 1);
  assert.equal(bareDateTimePickers('x.tsx', '<DatePicker\n  style={{ width: 1 }}\n  disabledDate={(d) => d > 1}\n  showTime\n/>').length, 1, '跨行、属性里有 > 的写法要认得出');
  assert.equal(bareDateTimePickers('x.tsx', '<DatePicker.RangePicker showTime={{ format: "HH:mm" }} />').length, 1);
  assert.equal(bareDateTimePickers('x.tsx', '<ProFormDateTimePicker name="at" />').length, 1);
  assert.deepEqual(bareDateTimePickers('x.tsx', 'a\nb\n<DatePicker showTime />'), ['x.tsx:3 · <DatePicker showTime />'], '行号要对');
  assert.equal(bareDateTimePickers('x.tsx', '<DatePicker style={{ width: 1 }} />').length, 0, '只选日期不受限');
  assert.equal(bareDateTimePickers('x.tsx', '<DatePicker.RangePicker allowEmpty={[true, true]} />').length, 0);
  assert.equal(bareDateTimePickers('x.tsx', '<ProFormDateRangePicker name="range" />').length, 0, '报表日期区间不受限');
  assert.equal(bareDateTimePickers('x.tsx', '{/*\n  原来是 <DatePicker showTime /> 按浏览器时区\n*/}\n// <DatePicker showTime />').length, 0, '注释里的不算');
  assert.equal(bareDateTimePickers('x.tsx', '<TenantDateTimePicker disableFuture />').length, 0);
  assert.equal(bareDateTimePickers('x.tsx', '<DatePicker style={{ width: 1 }} />\n<Checkbox showTime />').length, 0, 'showTime 必须在选择器自己的开标签里');
});

test('全后台守卫:「日期 + 时刻」一律用 TenantDateTimePicker,不许裸 DatePicker showTime', () => {
  const files = repoFiles(SCAN);
  assert.ok(files.length >= 100, `扫描面塌了:只扫到 ${files.length} 个后台 .tsx`);
  for (const must of [WITHDRAWALS, LOTTERY_DRAWS, 'src/app/admin/lottery-config/LotteryConfigTabs.tsx', 'src/app/admin/promo-rules/PromoBuilder.tsx']) {
    assert.ok(files.includes(must), `扫描面里没有 ${must}`);
  }
  const hits = files.filter((f) => f !== PICKER).flatMap((f) => bareDateTimePickers(f, read(f)));
  assert.deepEqual(hits, [],
    `后台出现了按运营电脑时区解释的「日期 + 时刻」输入 —— 换成 src/components/admin/TenantDateTimePicker.tsx(要禁选未来传 disableFuture):\n  ${hits.join('\n  ')}`);
});
