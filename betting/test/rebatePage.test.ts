import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import { rebateDayKeys, rebateDayFigures, withDayRebate, type PlayerRebateCategory } from '../src/lib/rebatePlayerView';

// 返水页改版第一期(2026-09-11,示意图 docs/prototypes/2026-09-11-rebate-redesign.html)的守卫。
//
// 承重的几条:
//  · 「昨日返水」口径 A(昨天打的流水)—— 卡片与顶部用**同一个日期键函数**,纯函数行为测;
//  · 实时 / 日结行按场馆合并,今天与昨天分开;
//  · 页面:两端各自的类别切换落点分开钉;卡片不显示成员规则标记(PO 定);
//    顶部条只在阶梯定价时出现(**等级定价那一支 2026-09-12 用户定删除**);顶部叫「昨日返水」不叫「昨日到账」。

/** 去注释,避免「注释里提了一嘴」被当成真实现。 */
function codeOf(path: string): string {
  return readFileSync(path, 'utf8')
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
}

const SHARED = 'src/app/(promo)/vip/shared.tsx';
const CENTER = 'src/app/(promo)/rebate/RebateCenter.tsx';

// ── ① 日期键:站点时区的今天与昨天 ─────────────────────────────────────────

test('日期键按站点时区切日,昨天跨月也对', () => {
  // UTC 01:00 = 东八区 09:00,仍是 9 月 1 日;昨天 = 8 月 31 日
  assert.deepEqual(rebateDayKeys(new Date('2026-09-01T01:00:00Z'), 480), { today: '2026-09-01', yesterday: '2026-08-31' });
  // UTC 03:00 = 西五区前一天 22:00,今天是 8 月 31 日
  assert.deepEqual(rebateDayKeys(new Date('2026-09-01T03:00:00Z'), -300), { today: '2026-08-31', yesterday: '2026-08-30' });
  // 跨年
  assert.deepEqual(rebateDayKeys(new Date('2027-01-01T00:30:00Z'), 480), { today: '2027-01-01', yesterday: '2026-12-31' });
});

// ── ② 按场馆合并:实时行与日结行合起来,今天与昨天分开 ───────────────────────────

test('今天 / 昨天按场馆合并:rt 与 dy 前缀剥掉合并,别的日期不算', () => {
  const T = '2026-09-11'; const Y = '2026-09-10';
  const f = rebateDayFigures([
    { groupKey: 'rt:evo', dateKey: T, turnoverCents: 100_000n, rebateCents: 600n },
    { groupKey: 'rt:evo', dateKey: Y, turnoverCents: 50_000n, rebateCents: 300n },
    { groupKey: 'dy:evo', dateKey: Y, turnoverCents: 20_000n, rebateCents: 100n },
    { groupKey: 'dy:pg', dateKey: Y, turnoverCents: 80_000n, rebateCents: 320n },
    { groupKey: 'sa', dateKey: T, turnoverCents: 7n, rebateCents: 0n },            // 老数据:没有前缀
    { groupKey: 'rt:evo', dateKey: '2026-09-09', turnoverCents: 999n, rebateCents: 999n }, // 前天:不算
  ], T, Y);
  assert.equal(f.todayTurnover.get('evo'), 100_000n);
  assert.equal(f.todayRebate.get('evo'), 600n);
  assert.equal(f.yesterdayRebate.get('evo'), 400n, '同一个场馆昨天的实时行与日结行没有合起来');
  assert.equal(f.yesterdayRebate.get('pg'), 320n);
  assert.equal(f.todayTurnover.get('sa'), 7n, '没有前缀的老数据丢了');
  assert.equal(f.todayRebate.get('pg'), undefined, '昨天的日结行被算进了今天');
});

test('补「今日已返 / 昨日返」:没数的场馆给 0,且不改入参', () => {
  const cats: PlayerRebateCategory[] = [{
    categoryKey: 'live', categoryLabel: '真人',
    venues: [
      { venueKey: 'evo', venueName: 'EVO', categoryKey: 'live', rule: 'vendor', ruleLabel: '厂商', priced: true, mode: 'realtime', pricing: 'matrix', myRateBps: 60, todayTurnoverCents: 0n, tierIndex: null, nextTierMinCents: null, toNextTierCents: null, nextTierBps: null, playedToday: false },
      { venueKey: 'pg', venueName: 'PG', categoryKey: 'live', rule: 'vendor', ruleLabel: '厂商', priced: true, mode: 'daily', pricing: 'matrix', myRateBps: 50, todayTurnoverCents: 0n, tierIndex: null, nextTierMinCents: null, toNextTierCents: null, nextTierBps: null, playedToday: false },
    ],
  }];
  const f = rebateDayFigures([{ groupKey: 'rt:evo', dateKey: 'T', turnoverCents: 1n, rebateCents: 6n }], 'T', 'Y');
  const out = withDayRebate(cats, f);
  assert.equal(out[0].venues[0].todayRebateCents, 6n);
  assert.equal(out[0].venues[1].todayRebateCents, 0n);
  assert.equal(out[0].venues[1].yesterdayRebateCents, 0n);
  assert.equal(cats[0].venues[0].todayRebateCents, undefined, '改了入参 —— 入参可能是缓存里那一份');
});

// ── ③ 取数接线:卡片与顶部同一个日期键 ───────────────────────────────────────

test('返水视图按今天 + 昨天两天取行,并用纯层合并', () => {
  const vv = codeOf('src/lib/vipView.ts');
  // 2026-09-11 返水第二期:「此刻」只取一次存进 `now`,日期键、实时汇总、「截至几点」共用它 ——
  // 各取一次会差几毫秒,跨零点那一刻日期键与实时汇总会落在不同的两天。判据不变。
  assert.match(vv, /const now = new Date\(\);/, '返水视图没有取「此刻」');
  assert.match(vv, /rebateDayKeys\(now, tz\)/, '返水视图没用共享的日期键函数');
  assert.match(vv, /dateKey: \{ in: \[todayKey, yesterdayKey\] \}/, '返水视图没取昨天的行 —— 卡片上的「昨日返」会恒为 0');
  assert.match(vv, /withDayRebate\(buildRebateCategories\(/, '比例表没补今日已返 / 昨日返');
});

test('顶部「昨日返水」由领取接口给,日期键与卡片同源', () => {
  const rc = codeOf('src/lib/rebateClaim.ts');
  const fn = regionFrom(rc, 'export async function rebateYesterdayCents(', '\n}', '昨日返水取数');
  assert.match(fn, /rebateDayKeys\(now, tenantTzOffsetMin\(tenant\)\)/, '昨日返水没用与卡片同一个日期键函数');
  assert.match(fn, /dateKey: yesterday/, '昨日返水不是按「昨天打的流水」(dateKey = 昨天)求和 —— 口径 A 被改了');
  const route = codeOf('src/app/api/vip/rebate/claim/route.ts');
  assert.match(route, /rebateYesterdayCents\(tenant, user\.id\)/, '领取接口没取昨日返水');
  assert.match(route, /yesterdayRebateCents: yesterday/, '昨日返水没进响应体');
});

// ── ④ 页面 ────────────────────────────────────────────────────────────────

test('顶部三个数:叫「昨日返水」(PO 定名),不叫「昨日到账」', () => {
  const card = regionFrom(codeOf(CENTER), 'function MyRebateCard(', 'function Stat(', '可领取卡片');
  assert.match(card, /label="昨日返水"/, '顶部没有「昨日返水」');
  assert.doesNotMatch(card, /昨日到账/, '又叫回了「昨日到账」—— PO 2026-09-11 定名「昨日返水」');
  assert.match(card, /label="累计返水"/);
  assert.match(card, /label="已领取"/);
});

test('场馆卡片不显示「厂商 / 自建分类 / 指定游戏」标记(PO 2026-09-11)', () => {
  const card = regionFrom(codeOf(SHARED), 'function VenueRateCard(', 'export function RebateModeStrip(', '场馆卡片');
  assert.doesNotMatch(card, /ruleLabel/, '场馆卡片又显示了成员规则标记');
});

// ⚠️ 「明细 ›」把场馆传出去这件事,原来是**一条** `match(/onDetail\(v\.venueKey\)/)` 罩着
// 两种卡片(矩阵卡 + 阶梯卡)—— 删掉其中一个的那一处照样绿(纪律 ②⁷)。2026-09-12 拆开钉。
for (const [label, from, to] of [
  ['矩阵场馆卡', 'function VenueRateCard(', 'function TieredVenueCard('],
  ['阶梯场馆卡', 'function TieredVenueCard(', 'export function RebateModeStrip('],
] as const) {
  test(`${label}上的「明细 ›」把场馆传出去`, () => {
    const card = regionFrom(codeOf(SHARED), from, to, label);
    assert.match(card, /\{detailLinks && <VenueDetailLink venueKey=\{v\.venueKey\} \/>\}/,
      `${label}上的「明细 ›」没有把场馆传出去`);
  });
}

test('「明细 ›」只在手机:跳独立页带场馆;电脑端场馆卡上没有(照 PC 原型)', () => {
  // 勘误(2026-09-23,PO 定):原来钉「两个落点:手机跳独立页 · 电脑滚到页内明细区」。
  // PO 定电脑端照 PC 原型(`NFGG-PC-优惠中心` 返水页)不内嵌明细,原型的场馆卡上也没有「明细 ›」,电脑那个落点随之删除。
  const link = regionFrom(codeOf(SHARED), 'function VenueDetailLink(', 'function VenueRateCard(', '明细链接');
  assert.match(link, /<Link href=\{rebateDetailHref\(venueKey\)\} className="[^"]*\blg:hidden\b/,
    '手机端那个落点没了 —— 手机上点「明细 ›」进不了独立页');
  assert.doesNotMatch(link, /<button|lg:inline/, '电脑端又长回了「明细 ›」—— PC 原型的场馆卡上没有');
  assert.doesNotMatch(link, /matchMedia|innerWidth/, '按屏宽分岔用了 JS 判定');
});

// ── 明细的两端形态:**两个方向各钉一条**(2026-09-12,PRD `2026-09-12-rebate-detail-page.md`)──
// 「一边有一边没有」是最容易写反的形态。合成「至少有一处」的话,删掉其中一端照样绿,
// 而那一端的玩家就永久失去入口(纪律 ②⁷ + frontend-aurora「入口守卫要按屏宽形态拆开钉」)。
test('手机端:返水页有通往独立页的入口行', () => {
  const page = codeOf(CENTER);
  assert.match(page, /<RebateDetailEntry \/>/, '手机端的明细入口不见了 —— 手机上再也进不去明细页');
  assert.match(page, /href=\{rebateDetailHref\(\)\}[\s\S]*?className="glass-thin[^"]*\blg:hidden\b/,
    '入口行没限定在手机端,或者地址不是从 `rebateDetailHref` 来的');
});

test('电脑端:返水页不内嵌明细,从「累计返水」卡的「明细 ›」进独立页(照 PC 原型)', () => {
  // 勘误(2026-09-23,PO 定「原型没有,我们也不需要有」):原来钉「电脑端明细仍然内嵌在本页」。
  // 两个方向都钉:内嵌不许回来 · 电脑端进明细的门必须还在(另一扇是左侧竖栏「└ 返水明细」,由 promoHub 钉)。
  const page = codeOf(CENTER);
  assert.doesNotMatch(page, /<DetailTabs\b|<RebateDetail\b/, '返水页又内嵌了明细 —— PC 原型没有,PO 定不要');
  assert.doesNotMatch(page, /\/api\/vip\/rewards/, '返水页又去取内嵌明细的数据了 —— 这一页已经没有消费方');
  const top = regionFrom(page, 'function DesktopRebateTop(', null, '电脑端顶部三卡');
  assert.match(top, /<Link href=\{rebateDetailHref\(\)\}/, '电脑端「累计返水」卡上的「明细 ›」没了 —— 桌面进明细页少一扇门');
  // 另一扇门:左侧竖栏「返水」下挂的「└ 返水明细」(分开钉,合成一条的话删掉一扇照样绿 —— 纪律 ②⁷)
  assert.match(codeOf('src/components/aurora/PromoNav.tsx'), /<Link href=\{rebateDetailHref\(\)\} className="pc-pnav-item pc-pnav-sub"[^>]*>└ 返水明细<\/Link>/,
    '电脑端左侧竖栏的「└ 返水明细」没了 —— 桌面进明细页少一扇门');
});

test('类别切换下面不再重复一行「类别名 · N 个场馆」(PO 2026-09-11,两端都删)', () => {
  const table = regionFrom(codeOf(SHARED), 'export function RebateTable(', 'function RebateCatButton(', '返水比例表');
  assert.doesNotMatch(table, /个场馆<\/span>/, '类别切换下面又挂回了「N 个场馆」—— PO 定删掉(当前类别在胶囊 / 图标列上已经高亮)');
  assert.doesNotMatch(table, /<h3[^>]*>\{cur\.categoryLabel\}<\/h3>/, '类别切换下面又挂回了当前类别名');
  // 删这一行的前提:手机左侧图标列上**还带着场馆数**。它没了的话,手机上就再也看不到这个数。
  assert.match(codeOf(SHARED), /<span className="au-hall-n">\{c\.venues\.filter\(\(v\) => v\.priced\)\.length\}<\/span>/,
    '手机图标列上的场馆数没了 —— 那是删掉「N 个场馆」那一行的前提');
});

test('类别切换:手机左侧图标列(与游戏厅同一个基元)', () => {
  const table = regionFrom(codeOf(SHARED), 'export function RebateTable(', 'function RebateCatButton(', '返水比例表');
  // 类名后面可以跟设计稿的修饰类(`nfgg-rebate-rail`),但基元 `.au-halls` 必须在 —— 它管着响应式显隐。
  assert.match(table, /<nav aria-label="返水类别" className="au-halls[^"]*">/, '手机端没有左侧类别图标列');
  assert.match(codeOf(SHARED), /className="au-hall" data-active=\{active\}/, '类别按钮没用游戏厅那个基元');
});

test('类别:电脑端所有类别上下铺开(lg 起才出现),手机那一半 lg 起让开', () => {
  // 勘误(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop §3.2 第 9 条):原来钉「电脑顶部一行类别胶囊」。
  // 照原型(`NFGG-PC-优惠中心` 返水页 `.vcat`)改成全部类别上下铺开、每类一个小标题,卡片还是同一个 `VenueRateCard`。
  // 与上一条**分开钉**:两端各一个落点,合成 `some` 的话删掉一端照样绿(纪律 ②⁷)。
  const table = regionFrom(codeOf(SHARED), 'export function RebateTable(', 'function RebateCatButton(', '返水比例表');
  assert.match(table, /<div className="pc-vcats hidden lg:block">\s*\{cats\.map\(\(c\) => <DesktopRebateCategory /,
    '电脑端没有铺开全部类别,或者没限定在 lg 起才出现');
  assert.match(table, /<div className="flex gap-2\.5 lg:hidden">/, '手机那一半(图标列 + 当前类别)在电脑上没让开 —— 会与铺开的类别一屏两处');
  const cat = regionFrom(codeOf(SHARED), 'function DesktopRebateCategory(', 'function RebateCatButton(', '电脑返水类别');
  assert.match(cat, /<h4>\{c\.categoryLabel\}<\/h4>/, '电脑端每个类别没有小标题');
  // 勘误(2026-09-23,PO 定电脑端严格照原型 `.vcard`):原来钉电脑端也渲染手机那张 `VenueRateCard`,
  // 原型的场馆卡结构不同(一行「名 · 结算 · 定价 … 比例」+「今日已打 / 今日已返」+ 冲档条),改为电脑端专用 `DesktopVenueCard`。
  // 「两份卡片必然漂」的担心改由下面两条接住:数只读同一份 `RebateVenue`(服务端算好的档位),冲档条宽度两端共用 `tierBarWidth`。
  assert.match(cat, /<DesktopVenueCard key=\{v\.venueKey\}/, '电脑端场馆卡不是原型那张 DesktopVenueCard');
  const desk = regionFrom(codeOf(SHARED), 'function DesktopVenueCard(', 'function RebateCatButton(', '电脑场馆卡');
  assert.match(desk, /tierBarWidth\(v\)/, '电脑场馆卡自己又算了一遍冲档条 —— 两端会画得不一样');
  const prog = regionFrom(codeOf(SHARED), 'function TierProgress(', 'export function RebateDayHeader', '手机冲档进度');
  assert.match(prog, /tierBarWidth\(v\)/, '手机冲档进度没走共用的 tierBarWidth');
});

test('顶部条:阶梯定价说上限', () => {
  // 区间收到 `TierProgress` 之前 —— 那是**场馆卡片里的冲档进度**,与 VIP 无关,
  // 切到 `RebateDetail` 会把它一起圈进来,下面那条反向断言就会误伤它(纪律 ②⁷ 的反面)。
  const strip = regionFrom(codeOf(SHARED), 'export function RebateModeStrip(', 'function TierProgress(', '顶部条');
  assert.match(strip, /view\.rebatePricing === 'tiered'/, '顶部条没有按定价模式分开说话');
  assert.match(strip, /今日返水上限/, '阶梯模式的顶部没有说上限');
});

test('返水页不许有 VIP 进度模块(2026-09-12 用户定删除)', () => {
  // 原来等级定价那一支画的是「VIP N · 进度条 · 还差 X 经验升 VIP N+1 · 查看 VIP ›」。
  // 用户定**从返水页删掉**:这一页只说返水,升级进度归 VIP 页。
  // 反向钉住它不许回来 —— 删除类需求最常见的复活方式是「下一个人觉得这里少了点什么」。
  // (09-12 当日那版留在未合入分支上,master 一直没生效,09-14 才补落地 —— 这条守卫当时也一起没进来。)
  const strip = regionFrom(codeOf(SHARED), 'export function RebateModeStrip(', 'function TierProgress(', '顶部条');
  assert.doesNotMatch(strip, /经验升 VIP/, '返水页又出现了「还差 X 经验升 VIP」');
  assert.doesNotMatch(strip, /查看 VIP/, '返水页又出现了通往 VIP 页的「查看 VIP ›」');
  assert.doesNotMatch(strip, /au-acc-from/, '返水页顶部又画了进度条(那个渐变只被进度条用)');
  assert.doesNotMatch(strip, /view\.toNextXpCents/, '顶部条又读了升级所需经验');
  // 等级定价下**整条不渲染**:光删掉内容、留一个空壳 div 的话,页面上会多出一块空玻璃。
  assert.match(strip, /\n  return null;\n\}/, '等级定价那一支不是直接 return null —— 会留下一个空框');
});

test('VIP 进度还剩 VIP 页一处落点 —— 别顺手一起删了', () => {
  // 「删一个入口之前,按屏宽形态列一遍它还剩哪些门」的同一条:返水页这一处删掉之后,
  // 玩家看升级进度**只剩 VIP 页**(优惠中心的「VIP」标签,手机底部 Tab 与电脑左竖栏都到得了)。
  // 那一处再没了就是能力消失,而两边代码单看都对。
  const vip = codeOf('src/app/(promo)/vip/VipCenter.tsx');
  // 词边界承重:不加的话字段被加后缀改名(toNextXpCentsV2)时原名仍是前缀,删掉进度照样绿(本条证伪时实撞)。
  assert.match(vip, /view\.toNextXpCents\b/, 'VIP 页丢了升级进度 —— 全站再没有地方看「还差多少经验」');
  assert.match(vip, /经验升级 VIP/, 'VIP 页不再说「再获得 X 经验升级 VIP N」');
});

test('返水页渲染顶部条,且比例表接了手机的「明细 ›」', () => {
  const page = codeOf(CENTER);
  assert.match(page, /<RebateModeStrip view=\{view\} \/>/, '返水页没有渲染顶部条');
  assert.match(page, /<RebateTable view=\{view\} detailLinks \/>/, '比例表没有接「明细 ›」(手机场馆卡进独立页要靠它)');
});

test('电脑端内嵌明细组件已删,别复活(2026-09-23)', () => {
  // 勘误(2026-09-23):原来这条钉「桌面端内嵌明细只接线、按天分组调纯层」。内嵌明细按 PO 定删除,
  // 被钉的 `RebateDetail` 已不存在(守卫退休条款 ①);按天分组的口径仍由 `test/rebateDetailSpec.test.ts`
  // 喂真实数据钉着,独立页的接线由它自己的守卫钉着。这里只反向钉住组件不许回来。
  assert.doesNotMatch(codeOf(SHARED), /export function RebateDetail\(/, '电脑端内嵌明细组件又回来了');
});
