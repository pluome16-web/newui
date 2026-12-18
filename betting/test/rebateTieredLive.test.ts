import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildRebateCategories, venueRateRow, needsLiveTurnover, sortTieredVenues,
  type PlayerVenueInput, type CategoryMetaInput, type LiveTurnover,
} from '../src/lib/rebatePlayerView';
import type { RebateBlock } from '../src/lib/rebateVenueSpec';
import { regionFrom } from './sliceAt';

// 返水第二期(PRD `docs/prd/2026-09-11-rebate-tiered-phase2.md`):阶梯场馆「今日已打」改成实时汇总。
//
// 前半段**喂真实数据形状真跑**(纯层);后半段是**接线**守卫 —— 纯函数写对、接错地方,
// 故障形态一模一样(纪律 ②⁗)。「今日已打算不算、谁来算」这件事,每个调用方**各钉一条**(纪律 ②⁷)。

const read = (p: string) => readFileSync(p, 'utf8');
// 滤掉注释行:注释里常常原样写着被扫的那句话(纪律 ②′ 的「注释也算命中」)。
const code = (s: string) => s.split('\n').filter((l) => {
  const t = l.trim();
  return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
}).join('\n');

const CATS: CategoryMetaInput[] = [{ key: 'live', label: '真人', sortOrder: 0 }, { key: 'egame', label: '电子', sortOrder: 1 }];
const V = (over: Partial<PlayerVenueInput> & { key: string }): PlayerVenueInput => ({
  name: over.key, categoryKey: 'live', rule: 'vendor', enabled: true, ...over,
});
const TIERS = [{ minCents: 50_000, bps: 15 }, { minCents: 100_000, bps: 20 }, { minCents: 300_000, bps: 30 }];
const TIERED: RebateBlock = { mode: 'tiered', tiers: { sa: TIERS, evo: TIERS } };

// ── ① 阶梯进度的五种状态(PRD §3.3)─────────────────────────────────────────

test('① 阶梯五种状态:未达档 / 中间档 / 恰好踩门槛 / 最高档 / 今天没玩', () => {
  const row = (t: bigint) => venueRateRow(V({ key: 'sa' }), TIERED, 0, t);

  const below = row(20_000n);
  assert.deepEqual([below.tierIndex, below.myRateBps, below.nextTierMinCents, below.toNextTierCents, below.nextTierBps, below.playedToday],
    [0, 0, 50_000, 30_000n, 15, true], '未达档:应是第 0 档、再打 $300 按第一档 0.15% 返');

  const mid = row(90_000n);
  assert.deepEqual([mid.tierIndex, mid.myRateBps, mid.nextTierMinCents, mid.toNextTierCents, mid.nextTierBps],
    [1, 15, 100_000, 10_000n, 20], '中间档:第 1 档 0.15%,再打 $100 全天按 0.2% 返');

  // 恰好踩在门槛上算**已达**(与 `rebateRateBps` 的 `>=` 同边界),下一档往后指一格。
  const exact = row(100_000n);
  assert.deepEqual([exact.tierIndex, exact.myRateBps, exact.nextTierMinCents, exact.nextTierBps], [2, 20, 300_000, 30]);

  const top = row(500_000n);
  assert.deepEqual([top.tierIndex, top.myRateBps, top.nextTierMinCents, top.toNextTierCents, top.nextTierBps],
    [3, 30, null, null, null], '最高档还给出了「下一档」—— 页面会说「再打 $0」');

  const none = row(0n);
  assert.equal(none.playedToday, false, '今日已打 0 应判成「今天没玩」(卡片变淡)');
  assert.equal(none.tierIndex, 0);
});

// ── ② 今日已打为空:推出来的字段一起为空,绝不按 0 算(PRD §3.6 R-17)──────────

test('② 阶梯 · 今日已打为空 → 当前档比例、档序号、下一档、差额、是否玩过**一起为空**', () => {
  const r = venueRateRow(V({ key: 'sa' }), TIERED, 0, null);
  assert.equal(r.todayTurnoverCents, null);
  assert.equal(r.myRateBps, null, '今日已打为空却给了当前档比例 —— 那就是按 0 算出来的「0%」,360 抽屉会照着念');
  assert.deepEqual([r.tierIndex, r.nextTierMinCents, r.toNextTierCents, r.nextTierBps, r.playedToday], [null, null, null, null, null]);
  assert.equal(r.tiers?.length, 3, '取不到的时候档位表照常给(页面上仍可展开看规则)');
  assert.equal(r.priced, true, '取不到不等于没定价 —— 两者在页面上是两句不同的话');
});

test('② 等级定价 · 今日已打为空不影响比例(比例由等级决定)', () => {
  const block: RebateBlock = { mode: 'matrix', matrix: { pp: { '0': 30 } } };
  const r = venueRateRow(V({ key: 'pp' }), block, 0, null);
  assert.equal(r.myRateBps, 30);
  assert.equal(r.todayTurnoverCents, null);
  assert.equal(r.playedToday, null);
});

// ── ③ 两路来源:实时读结算行、次日读实时汇总,**替代不相加**(PRD §3.2 R-2)──────

const MIXED: RebateBlock = {
  mode: 'matrix',
  matrix: { rt: { '0': 10 }, dy: { '0': 10 } },
  settleMode: { rt: 'realtime', dy: 'daily' },
};
const venues2 = [V({ key: 'rt' }), V({ key: 'dy' })];
const rowsToday = new Map([['rt', 4_000n], ['dy', 7_000n]]); // dy 那 7000 是当天中途从实时改成次日之前留下的实时行

test('③ 次日场馆取实时汇总、实时场馆取结算行;次日那一格**不许**再加当天的结算行', () => {
  const cats = buildRebateCategories(venues2, CATS, MIXED, 0, rowsToday, { status: 'ok', byVenue: new Map([['dy', 20_000n]]) });
  const by = new Map(cats[0].venues.map((v) => [v.venueKey, v.todayTurnoverCents]));
  assert.equal(by.get('rt'), 4_000n, '实时场馆应照旧读当天结算行');
  assert.equal(by.get('dy'), 20_000n,
    '次日场馆的「今日已打」不等于实时汇总 —— 若是 27000 就是把实时行又加了一遍(实时汇总已经含全天的注)');
});

test('③ 实时汇总里没有的次日场馆 = 今天 0(算了、今天没玩),不是空', () => {
  const cats = buildRebateCategories(venues2, CATS, MIXED, 0, new Map(), { status: 'ok', byVenue: new Map() });
  assert.equal(cats[0].venues.find((v) => v.venueKey === 'dy')!.todayTurnoverCents, 0n);
});

test('③ 没要 / 取不到:次日场馆为空,实时场馆照旧有数', () => {
  for (const live of [{ status: 'skipped' }, { status: 'failed' }] as LiveTurnover[]) {
    const cats = buildRebateCategories(venues2, CATS, MIXED, 0, rowsToday, live);
    const by = new Map(cats[0].venues.map((v) => [v.venueKey, v.todayTurnoverCents]));
    assert.equal(by.get('dy'), null, `状态 ${live.status} 时次日场馆给了数 —— 应为空,不许用 0 顶替`);
    assert.equal(by.get('rt'), 4_000n, `状态 ${live.status} 时实时场馆也被置空了 —— 它不依赖实时汇总`);
  }
});

test('③ 阶梯租户取不到时,当前档比例为空(不是 0%)', () => {
  const cats = buildRebateCategories([V({ key: 'sa' })], CATS, TIERED, 0, new Map(), { status: 'failed' });
  assert.equal(cats[0].venues[0].myRateBps, null);
});

// ── ④ 跳过条件:没有「已定价的次日场馆」就不做实时汇总(PRD §3.7)────────────

test('④ 要不要实时汇总:只看「启用 + 已定价 + 次日结算」', () => {
  const allRt: RebateBlock = { mode: 'matrix', matrix: { a: { '0': 10 } }, settleMode: { a: 'realtime' } };
  assert.equal(needsLiveTurnover([V({ key: 'a' })], allRt), false, '全部实时的租户也在做实时汇总 —— 白付查询');
  assert.equal(needsLiveTurnover([V({ key: 'a' })], { mode: 'matrix', matrix: { a: { '0': 10 } } }), true,
    '次日场馆(未配结算方式默认次日)没有触发实时汇总 —— 它的「今日已打」会是空');
  assert.equal(needsLiveTurnover([V({ key: 'x' })], allRt), false, '未定价的场馆不计提,不该触发汇总');
  assert.equal(needsLiveTurnover([V({ key: 'a', enabled: false })], { mode: 'matrix', matrix: { a: { '0': 10 } } }), false,
    '禁用的场馆触发了汇总');
  assert.equal(needsLiveTurnover([V({ key: 'sa' })], TIERED), true, '阶梯场馆(一律次日)没有触发实时汇总');
});

// ── ⑤ 阶梯排序(PRD §3.4,D-3 = A)───────────────────────────────────────────

test('⑤ 排序四档:差得少的在前 → 已到最高档 → 没玩 / 为空;同档保持后台行序', () => {
  const S = (key: string, playedToday: boolean | null, toNextTierCents: string | null) => ({ key, playedToday, toNextTierCents });
  const input = [
    S('a-没玩', false, '50000'),
    S('b-差1500', true, '150000'),
    S('c-最高档', true, null),
    S('d-差100', true, '10000'),
    S('e-差1500', true, '150000'),
    S('f-为空', null, null),
  ];
  assert.deepEqual(sortTieredVenues(input).map((x) => x.key),
    ['d-差100', 'b-差1500', 'e-差1500', 'c-最高档', 'a-没玩', 'f-为空']);
  assert.deepEqual(input.map((x) => x.key)[0], 'a-没玩', '原地改了入参数组');
  // 服务端形状(BigInt)同一个函数也要排得对 —— 前端与测试共用它,别让前端另写一份。
  const big = [{ k: 'x', playedToday: true, toNextTierCents: 9n }, { k: 'y', playedToday: true, toNextTierCents: 1n }];
  assert.deepEqual(sortTieredVenues(big).map((x) => x.k), ['y', 'x']);
  // 按**金额**比,不是按字符串比:'9' > '10' 是字符串序,会把差 $0.09 的排到差 $0.10 后面。
  assert.deepEqual(sortTieredVenues([S('ten', true, '10'), S('nine', true, '9')]).map((x) => x.key), ['nine', 'ten']);
});

// ── ⑥ 接线:谁算、谁不算(PRD §3.6)—— 每个调用方各一条 ─────────────────────

test('⑥ 视图:只有显式要的时候才做实时汇总,默认不要', () => {
  const vip = code(read('src/lib/vipView.ts'));
  const rv = regionFrom(vip, 'async function rebateView', 'export async function vipCenterView', '返水第二期 · rebateView');
  assert.match(rv, /!wantLive\s*\?\s*\{ status: 'skipped' \}/, '没要的时候没有给 skipped —— 要么白算,要么给了一个像真的 0');
  assert.match(rv, /!needsLiveTurnover\(venues, block\)/, '跳过条件没接上 —— 全部实时的租户也在做实时汇总');
  assert.match(rv, /await todayDailyVenueTurnover\(tenant, user\.id, now\)/, '视图没有调实时汇总');
  // ⚠️ 2026-09-12 汇流:结尾从 `live)` 放宽成 `live[,)]` —— 远端那条线在装配后面又加了
  // 一个「活动加成」入参。钉的事情没变:实时汇总真的喂进了比例表。
  assert.match(rv, /buildRebateCategories\(venues, categories, block, level, figures\.todayTurnover, live[,)]/, '实时汇总没有喂进比例表');
  assert.match(rv, /rebateLiveStatus: live\.status/, '状态没有带给页面 —— 页面只能从空值去猜');
  const vc = regionFrom(vip, 'export async function vipCenterView', 'export type', '返水第二期 · vipCenterView');
  assert.match(vc, /const wantLive = opts\.liveTurnover === true;/, '默认值不是「不要」');
});

test('⑥ 返水页要实时数(`/api/vip?live=1`),接口按参数转给视图', () => {
  assert.match(code(read('src/app/(promo)/rebate/RebateCenter.tsx')), /fetch\('\/api\/vip\?live=1'\)/, '返水页取数没带 live=1 —— 次日场馆的今日已打全是空');
  const route = code(read('src/app/api/vip/route.ts'));
  assert.match(route, /searchParams\.get\('live'\) === '1'/, '接口没读 live 参数');
  assert.match(route, /vipCenterView\(tenant, dbUser, \{ liveTurnover: wantLive \}\)/, '接口读了参数却没转给视图');
});

test('⑥ VIP 页不要实时数(它不显示比例表)', () => {
  const vc = code(read('src/app/(promo)/vip/VipCenter.tsx'));
  // 先断言要守的那件事,再断言前置 —— 顺序反了的话,「VIP 页也带了 live=1」会先撞上前置断言,
  // 红的文案说「写法变了」而不是「VIP 页也要了实时数」(证伪时当场撞到)。
  assert.doesNotMatch(vc, /\/api\/vip\?live=1/, 'VIP 页也要了实时数 —— 它不显示比例表,每次打开白付一次汇总');
  assert.match(vc, /fetch\('\/api\/vip'\)/, 'VIP 页取数的写法变了 —— 这条守卫要跟着核一遍');
});

test('⑥ 后台 360 抽屉要实时数(客服照「今日打码」跟玩家说话)', () => {
  assert.match(code(read('src/lib/adminPlayerRewards.ts')), /vipCenterView\(tenant, user, \{ liveTurnover: true \}\)/,
    '360 抽屉没要实时数 —— 次日场馆「今日打码」会是空');
  assert.match(code(read('src/lib/adminPlayerRewards.ts')), /liveStatus: vip\.rebateLiveStatus/, '取数状态没带给抽屉');
});

test('⑥ AI 客服不要实时数(只用等级与经验)', () => {
  const sup = code(read('src/lib/supportDataApi.ts'));
  // 顺序同上一条:要守的那件事在前,前置在后。
  assert.doesNotMatch(sup, /liveTurnover/, 'AI 客服要了实时数 —— 它根本不念返水比例表');
  assert.match(sup, /vipCenterView\(tenant, u\)/, 'AI 客服取 VIP 的写法变了 —— 这条守卫要跟着核一遍');
});

test('⑥ 游戏页标签:只在阶梯时做实时汇总,且不再读结算行;为空时整个不显示返水', () => {
  const vip = code(read('src/lib/vipView.ts'));
  const tag = regionFrom(vip, 'export async function gameVipTag', 'export interface VipUser', '返水第二期 · gameVipTag');
  const iTier = tag.indexOf("if (cfg.pricing === 'tiered') {");
  const iLive = tag.indexOf('await todayDailyVenueTurnover(tenant, user.id)');
  assert.ok(iTier > 0 && iLive > 0, '前置断言:游戏页标签的两个锚点丢了 —— 这条守卫在空转');
  assert.ok(iTier < iLive, '等级定价的游戏页也在做实时汇总 —— 游戏页每次打开都在服务端直出');
  assert.doesNotMatch(tag, /rebateSettlement/, '游戏页标签又去读结算行了 —— 次日场馆当天没有行,会写「返水 0%」');
  assert.match(tag, /if \(row\.myRateBps != null\) \{/, '当前档为空时仍在拼「返水 x%」');
  assert.doesNotMatch(vip, /todayVenueTurnover/, '读结算行的旧函数又回来了');
});

test('⑥ 实时汇总:只汇总这个玩家;失败返回 failed、写日志,不返回 0', () => {
  const acc = code(read('src/lib/rebateAccrual.ts'));
  const fn = regionFrom(acc, 'export async function todayDailyVenueTurnover', 'async function settleDailyRebateForDate', '返水第二期 · 实时汇总');
  // 「只看这个玩家」是**性能**条件:结果按玩家分桶,忘传数值照样对 —— 值抓不到,只能在这里钉。
  assert.match(fn, /aggregateDailyVenueBuckets\(tenant, tz, rebateDateKey\(now, tz\), \{ userId \}\)/,
    '实时汇总没传「只看这个玩家」—— 数值照样对,但每次打开返水页都把全租户汇总一遍');
  assert.match(fn, /netTurnoverCents\(b\.turnover, b\.refunded\)/, '实时数没按次日结算的口径扣退款夹 0');
  assert.match(fn, /catch \(e\) \{\s*console\.error\([^;]*;\s*return \{ status: 'failed' \};/,
    '失败时没有「写日志 + 返回 failed」—— 要么静默,要么吞成了 0');
});

// ── ⑦ 页面:阶梯卡片、取不到、截至几点(PRD §3.3 / §3.5 / §3.8)—— 每种状态各一条 ─────────
// 渲染层单测看不见;这几条钉「每种状态都有自己的说法」,样子靠实机截图验(纪律:渲染只有实机)。

const SHARED = 'src/app/(promo)/vip/shared.tsx';
const cardOf = () => regionFrom(code(read(SHARED)), 'function TieredVenueCard(', 'export function RebateModeStrip', '返水第二期 · 阶梯卡片');
// 勘误(2026-09-23):终点锚原是已删除的 `RebateDetail`(电脑端内嵌明细),改用紧随其后的 `RebateDayHeader`。
const progOf = () => regionFrom(code(read(SHARED)), 'function TierProgress(', 'export function RebateDayHeader', '返水第二期 · 冲档进度');

test('⑦ 阶梯卡片 · 今天没玩:变淡,只写起返门槛与最高比例(示意图 PG 那张)', () => {
  const c = cardOf();
  assert.match(c, /known && v\.playedToday === false/, '「今天没玩」没有按服务端给的 playedToday 判');
  assert.match(c, /今天还没玩/);
  assert.match(c, /起返 \{pct\(tiers\[0\]\.bps\)\}/, '没玩的场馆没写起返比例');
  assert.match(c, /最高 \{pct\(tiers\[tiers\.length - 1\]\.bps\)\}/, '没玩的场馆没写最高比例');
});

test('⑦ 阶梯卡片 · 标题:第 N 档 / 未达档,都取服务端算好的档序号', () => {
  const c = cardOf();
  assert.match(c, /第 \$\{v\.tierIndex\} 档/, '标题没写「第 N 档」');
  assert.match(c, /'未达档 · 0%'/, '没到第一档时没有说法');
});

test('⑦ 阶梯卡片 · 取不到:明说取不到,不画进度、不说当前档', () => {
  const c = cardOf();
  assert.match(c, /const known = live === 'ok' && v\.todayTurnoverCents != null && v\.myRateBps != null;/,
    '「知道今日已打」的判定不再同时看状态与两个值');
  assert.match(c, /\{known \? <TierProgress/, '取不到时仍在画冲档进度 —— 那就是按 0 画的');
  assert.match(c, /live === 'failed' \? '今日进度暂时取不到,稍后刷新'/, '取不到时没有说法');
});

test('⑦ 阶梯卡片 · 档位表默认收起,网格行动画,减少动效下不动', () => {
  const c = cardOf();
  assert.match(c, /const \[open, setOpen\] = useState\(false\);/, '档位表不是默认收起');
  assert.match(c, /aria-expanded=\{open\}/, '开关不是一个会报告展开状态的按钮');
  assert.match(c, /gridTemplateRows: open \? '1fr' : '0fr'/, '展开收起没用网格行 1fr↔0fr(玩家端规范)');
  assert.match(c, /motion-reduce:transition-none/, '减少动效设置下仍在做展开动画');
});

test('⑦ 冲档进度:进度条是装饰、那句话写「今天全部流水」、最高档另有说法', () => {
  const p = progOf();
  assert.match(p, /<div aria-hidden className="h-1\.5/, '进度条没标成装饰 —— 读屏会念一个没有意义的条');
  assert.match(p, /再打 <b[^>]*>\{formatUsdCents\(v\.toNextTierCents/, '「再打 $X」没了');
  assert.match(p, /今天全部流水<\/b>按 <b[^>]*>\{pct\(v\.nextTierBps/, '那句话没用下一档比例 —— 或没写「今天全部流水」(阶梯整天按档算,这是最打动人的一点)');
  assert.match(p, /已到最高档/, '最高档没有自己的说法');
});

test('⑦ 等级定价的次日场馆:今日有效投注 · 明天结算;取不到有说法', () => {
  const s = code(read(SHARED));
  const card = regionFrom(s, 'function VenueRateCard(', 'function TieredVenueCard(', '返水第二期 · 场馆卡片');
  assert.match(card, /live === 'ok' && v\.todayTurnoverCents != null/, '次日场馆的今日有效投注没有按状态判');
  assert.match(card, /· 明天结算/, 'D-2:次日场馆没写「今日有效投注 $X · 明天结算」');
  assert.match(card, /'今日有效投注暂时取不到'/, '次日场馆取不到时没有说法');
});

test('⑦ 顶部条:进度截至几点,只在算了的时候写,时刻来自服务端', () => {
  const strip = regionFrom(code(read(SHARED)), 'export function RebateModeStrip', 'function TierProgress(', '返水第二期 · 顶部条');
  assert.match(strip, /view\.rebateLiveStatus === 'ok' \? ` · 进度截至 \$\{fmtDateTime\(view\.rebateAsOf, view\.timezoneOffsetMin\)/,
    '「进度截至几点」没有、或没用服务端的取数时刻(用了玩家电脑的钟)');
});

test('⑦ 360 抽屉:次日场馆的今日打码与阶梯比例,取不到时写取不到', () => {
  const d = code(read('src/app/admin/users/Profile360Drawer.tsx'));
  assert.match(d, /g\.myRateBps != null/, '阶梯比例为空时抽屉仍按数字渲染 —— 会写 NaN% 或 0%');
  assert.match(d, /当前档取数失败/);
  assert.match(d, /g\.todayTurnoverCents != null/, '今日打码为空时抽屉仍按金额渲染');
  assert.match(d, /d\.rebate\.liveStatus === 'failed' \? '取数失败'/, '今日打码取不到时没有按状态说话');
});
