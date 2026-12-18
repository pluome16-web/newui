import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';

// 电脑端优惠中心(≥1024px)按 NFGG PC 原型改版的守卫(PRD `docs/prd/2026-09-23-pc-nfgg-desktop.md`
// §3.2 第 9、10 条;§-1 第 8、9 条)。原型:`~/Downloads/pc 端修复归档/NFGG-PC-优惠中心.html` · `NFGG-PC-返水明细.html`。
//
// 这一批**只换电脑端的展示**,承重的是三件「改坏了不报错、只有打开浏览器才看得见」的事:
//  ① 电脑端复用的是**同一份**组件与动作(活动卡正文 / 领取返水 / 奖金面板 / 签到面板)—— 抄一份就是两套;
//  ② 手机那一半一个都没被挪走(`lg:hidden` 的那几处、330 宽的签到框);
//  ③ 原型里系统还没有的入口一律走「正在接入」,不伪造。
// 逐条各钉(纪律 ②⁷):合成「至少有一处」的话,删掉其中一处照样绿。

/** 去注释,避免「注释里提了一嘴」被当成真实现。 */
function codeOf(path: string): string {
  return readFileSync(path, 'utf8')
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
}

const NAV = 'src/components/aurora/PromoNav.tsx';
const PROMOS = 'src/app/(promo)/promotions/PromotionsClient.tsx';
const REBATE = 'src/app/(promo)/rebate/RebateCenter.tsx';
const VIP = 'src/app/(promo)/vip/VipCenter.tsx';
const FEED = 'src/app/(promo)/rebate/detail/RebateDetailFeedClient.tsx';
const CSS = 'src/styles/pc/promo.css';

// ── ① 外框 ────────────────────────────────────────────────────────────────────

test('外框:电脑端标题在右列第一行、内容在右列第二行、竖栏跨两行', () => {
  const shell = regionFrom(codeOf(NAV), 'export function PromoShell(', 'function MobileCheckinEntry(', '优惠中心外框');
  assert.match(shell, /className="nfgg-promo-head pc-ph1 [^"]*\blg:col-start-2 lg:row-start-1\b/, '电脑端标题不在右列第一行(原型 .ph1 在内容上方)');
  assert.match(shell, /className="pc-pmain min-w-0 lg:col-start-2 lg:row-start-2"/, '电脑端内容不在右列第二行');
  const rail = regionFrom(codeOf(NAV), 'function PromoRail(', 'export function PromoIntro(', '电脑竖栏');
  assert.match(rail, /lg:row-span-2 lg:row-start-1/, '电脑竖栏没有跨两行(会被标题行顶下去)');
});

test('外框:电脑端大标题叫「优惠中心」,下面一行说明;子页换成子页自己的说明', () => {
  const shell = regionFrom(codeOf(NAV), 'export function PromoShell(', 'function MobileCheckinEntry(', '优惠中心外框');
  assert.match(shell, /<span className="hidden lg:inline">优惠中心<\/span>/, '电脑端大标题不是「优惠中心」');
  assert.match(shell, /<p className="pc-ph1-sub hidden lg:block">\{sub \? sub\.desktopSubtitle \?\? sub\.subtitle : '活动 · 返水 · VIP · 任务'\}<\/p>/,
    '电脑端标题下那一行说明没了');
});

test('各页自己的说明行(PromoIntro)电脑端不渲染 —— 原型只有外框那一行', () => {
  const intro = regionFrom(codeOf(NAV), 'export function PromoIntro(', null, 'PromoIntro');
  assert.match(intro, /className="nfgg-promo-intro px-1 text-sm lg:hidden"/, 'PromoIntro 在电脑端又出现了 —— 标题下会有两行说明');
});

// ── ② 签到:电脑标题行按钮 + 同一个弹窗、同一个面板 ─────────────────────────────

test('签到:电脑按钮与手机圆钮在同一个组件里,打开同一个弹窗里的同一个 CheckinPanel', () => {
  const entry = regionFrom(codeOf(NAV), 'function MobileCheckinEntry(', 'function PromoTabRow(', '签到入口');
  assert.match(entry, /<button type="button" className="pc-ck-entry hidden lg:inline-flex"[^>]*onClick=\{activate\}/, '电脑端标题行没有签到按钮,或没走同一个 activate(未登录会不引导登录)');
  assert.equal((entry.match(/<Modal /g) ?? []).length, 1, '签到弹窗不止一个 —— 两端会各开一套');
  assert.match(entry, /<CheckinPanel compact onClose=\{\(\) => setOpen\(false\)\} \/>/, '弹窗里不再是那一个 CheckinPanel');
});

test('签到(手机那一半不动):圆钮仍是 lg:hidden,弹窗手机宽度仍是 330', () => {
  const entry = regionFrom(codeOf(NAV), 'function MobileCheckinEntry(', 'function PromoTabRow(', '签到入口');
  assert.match(entry, /className="nfgg-promo-checkin lg:hidden"/, '手机签到圆钮被改了');
  assert.match(entry, /maxWidth="max-w-\[330px\] lg:max-w-\[560px\] pc-ckmodal"/, '签到弹窗的宽度不是「手机 330 · 电脑 560」');
});

test('签到:/checkin 直链上由标题行的签到按钮亮(竖栏里没有签到那一项)', () => {
  const shell = regionFrom(codeOf(NAV), 'export function PromoShell(', 'function MobileCheckinEntry(', '优惠中心外框');
  assert.match(shell, /active=\{current\?\.key === 'checkin'\}/, '/checkin 上电脑端没有任何高亮');
});

// ── ③ 活动 ────────────────────────────────────────────────────────────────────

test('活动:电脑分类竖条与手机同一个分组判定(「综合」≠「全部」)', () => {
  const src = codeOf(PROMOS);
  assert.match(src, /function inCategory\(promo: PromoView, categoryKey: string\): boolean \{\s*return categoryKey === 'all' \? promo\.categoryKeys\.length === 0 : promo\.categoryKeys\.includes\(categoryKey\);/,
    '分组判定变了 —— 「综合」必须是「没绑分类的全站活动」,不是全部');
  const desk = regionFrom(src, '<nav className="pc-pcat"', '</nav>', '电脑分类竖条');
  assert.match(desk, /promos\.filter\(\(promo\) => inCategory\(promo, category\.key\)\)\.length/, '电脑分类竖条的计数没走共享判定');
  assert.match(src, /const mobileShown = promos\.filter\(\(promo\) => inCategory\(promo, mobileCategory\)\);/, '手机列表没走共享判定');
});

test('活动:电脑卡片的正文就是 FullPromoCard(条款与行动按钮不另写一份)', () => {
  const card = regionFrom(codeOf(PROMOS), 'function DesktopPromoCard(', 'export function PromotionsClient(', '电脑活动卡');
  assert.match(card, /<div className="pc-pcb">[\s\S]*<FullPromoCard p=\{p\} loggedIn=\{loggedIn\} \/>/, '电脑活动卡的正文不是 FullPromoCard');
  assert.doesNotMatch(card, /EnrollButton|ApplyButton|href="\/wallet\/deposit"/, '电脑活动卡自己又写了一遍行动按钮 —— 两套判定必然漂');
});

// ── ④ 返水 ────────────────────────────────────────────────────────────────────

test('返水:电脑三格与手机卡共用同一个领取动作;手机卡电脑端让开', () => {
  const src = codeOf(REBATE);
  const top = regionFrom(src, 'function DesktopRebateTop(', 'function Stat(', '电脑返水三格');
  assert.match(top, /const \{ busy, msg, doClaim \} = useRebateClaim\(onClaimed\);/, '电脑三格自己写了一遍领取');
  const card = regionFrom(src, 'function MyRebateCard(', 'function DesktopRebateTop(', '手机返水卡');
  assert.match(card, /const \{ busy, msg, doClaim \} = useRebateClaim\(onClaimed\);/, '手机返水卡不再走共享的领取动作');
  assert.match(card, /className="nfgg-rebate-sumcard glass rounded-3xl p-5 sm:p-6 lg:hidden"/, '手机返水卡在电脑端没让开 —— 会与三格一屏两处');
  assert.match(src, /<DesktopRebateTop claim=\{claim\} onClaimed=\{loadClaim\} \/>/, '电脑三格没有渲染');
});

test('返水:电脑「累计返水」那一格带「明细 ›」进明细页(地址走 rebateDetailHref)', () => {
  const top = regionFrom(codeOf(REBATE), 'function DesktopRebateTop(', 'function Stat(', '电脑返水三格');
  assert.match(top, /<Link href=\{rebateDetailHref\(\)\} className="pc-rb-link">明细 ›<\/Link>/, '电脑端「累计返水」那格没有进明细页的入口');
});

// ── ⑤ VIP ─────────────────────────────────────────────────────────────────────

test('VIP:电脑端「我的奖金」就是 BonusPanel,且只在电脑宽度下挂载(手机不替它多取一次数)', () => {
  const src = codeOf(VIP);
  const bonus = regionFrom(src, 'function DesktopMyBonus(', 'function RewardRecords(', '我的奖金');
  assert.match(bonus, /<BonusPanel \/>/, '电脑端「我的奖金」不是奖金页那个 BonusPanel');
  assert.match(bonus, /window\.matchMedia\('\(min-width: 1024px\)'\)/, '「我的奖金」没按电脑宽度挂载 —— 手机 VIP 页会白打一次奖金接口');
  assert.match(bonus, /useState\(false\)/, '首渲染就按屏宽决定挂不挂 —— 服务端不知道屏宽,会水合失败');
  assert.match(src, /<DesktopMyBonus \/>/, '「我的奖金」没有渲染');
});

test('VIP:电脑端「等级权益」是可展开的等级行,当前等级默认展开', () => {
  const ladder = regionFrom(codeOf(VIP), 'function DesktopTierLadder(', 'function DesktopMyBonus(', '电脑等级行');
  assert.match(ladder, /useState<Set<number>>\(\(\) => new Set\(\[view\.level\]\)\)/, '当前等级没有默认展开');
  assert.match(ladder, /aria-expanded=\{open\}/, '等级行不是可展开的按钮');
  assert.match(ladder, /formatUsdCents\(tierRewardTotal\(tier, view\)\)/, '等级行的「总奖金」没走与手机同一个合计');
});

// ── ⑥ 返水明细 ────────────────────────────────────────────────────────────────

test('返水明细:电脑端场馆筛选是下拉,选中仍走 pickVenue(清空 + 从第一批取)', () => {
  const src = codeOf(FEED);
  assert.match(src, /<select value=\{venue \?\? ''\} disabled=\{busy\} onChange=\{\(e\) => pickVenue\(e\.target\.value \|\| null\)\}>/,
    '电脑端场馆下拉没接 pickVenue —— 换场馆不会清空旧行');
  assert.match(src, /<option value="">全部场馆<\/option>/, '下拉里没有「全部场馆」');
  assert.match(src, /className="nfgg-rebate-chips" role="tablist"/, '手机场馆胶囊被动了');
});

// ── ⑦ 样式:原型数值 ─────────────────────────────────────────────────────────

for (const [name, re] of [
  ['竖栏 232 宽', /\.pc-pnav \{ width: 232px;/],
  ['活动 120px 分类竖条 + 内容', /\.pc-pwrap \{ display: grid; grid-template-columns: 120px 1fr;/],
  ['活动两列卡', /\.pc-pcards \{ display: grid; grid-template-columns: 1fr 1fr;/],
  ['活动卡 110px 渐变头', /\.pc-pcv \{ height: 110px;/],
  ['返水三格 1.4fr 1fr 1fr', /\.pc-rbtop \{ display: grid; grid-template-columns: 1\.4fr 1fr 1fr;/],
  ['场馆卡两列', /\.pc-vgrid \{ display: grid; grid-template-columns: 1fr 1fr;/],
  ['VIP 等级展开五格', /\.pc-lv-body \{ display: grid; grid-template-columns: repeat\(5, 1fr\);/],
  // 勘误(2026-09-23,PO 定电脑端严格照原型 `#ckModal`):原来钉「手机那套格子在电脑弹窗里改成 7 列」;电脑端改成自己的一排七格(`CheckinPanel` 的 `pc-ck` 分支),
  // 判据不变(七格一排),改钉新类;`minmax(0, 1fr)` 是真实金额($100.00 起)比原型演示数宽时不把第 7 格挤出弹窗。
  ['签到七格一排', /\.pc-ckgrid \{ display: grid; grid-template-columns: repeat\(7, minmax\(0, 1fr\)\);/],
] as const) {
  test(`样式照原型:${name}`, () => {
    assert.match(readFileSync(CSS, 'utf8'), re, `${name} 不是原型的数值了`);
  });
}

// ── 2026-09-23 PO 定电脑端严格照原型:配图 / 小图标 / 明细行 ──────────────────────────

test('活动卡渐变头照原型 ART 四组、按活动 id 散列取(不读运营上传的活动图)', () => {
  const card = regionFrom(codeOf(PROMOS), 'function DesktopPromoCard(', 'export function PromotionsClient(', '电脑活动卡');
  assert.match(card, /<div className="pc-pcv" style=\{\{ background: desktopArt\(p\.id\) \}\}>/, '电脑活动卡渐变头没按 id 取原型那组渐变');
  assert.doesNotMatch(card, /imageUrl|bannerUrl|<img/, '电脑活动卡又画了运营上传的图');
});

test('电脑竖栏小图标照原型 emoji(手机横排仍是 SVG)', () => {
  const src = codeOf(NAV);
  assert.match(src, /promotions: '🎁',[\s\S]*rebate: '💧',[\s\S]*vip: '👑'/, '电脑竖栏图标不是原型那组 emoji');
  assert.match(src, /const MOBILE_ICONS[^=]*= \{\s*promotions: <NfggGiftOutlined \/>/, '手机横排图标被一起换成了 emoji');
});

test('明细行(电脑):图标 + 两行文字 + 金额下注明计提方式(原型 .fi)', () => {
  const row = regionFrom(codeOf('src/app/(promo)/vip/shared.tsx'), 'export function RebateRowItem(', null, '明细行');
  assert.match(row, /<span className="pc-fi-ic" aria-hidden>\{rowEmoji\(r\.groupKey\)\}<\/span>/, '明细行没有左侧图标');
  assert.match(row, /<span className="pc-fi-amt">\+\{formatUsdCents\(r\.rebateCents\)\}<small>\{daily \? '次日汇总' : '即时计提'\}<\/small><\/span>/, '金额下面没注明计提方式');
});
