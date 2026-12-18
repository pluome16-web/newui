import test from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import {
  PROMO_TABS, PROMO_PATHS, PROMO_SUBPAGES, MOBILE_PROMO_EXTRA_TABS, visiblePromoTabs, isPromoPath, promoTabBadge, promoTabOf, promoSubpageOf,
} from '../src/components/aurora/promoRoutes';
import { isBettingPath } from '../src/components/aurora/gameRoutes';

// 优惠中心(PRD `docs/prd/2026-09-11-promo-hub.md`)的守卫。
//
// 这一批的承重承诺都属于「改坏了不报错、只会悄悄错」:
//  · 标签过滤口径(关签到 / 关 VIP)—— 喂真实开关跑纯函数,不 grep;
//  · 三处高亮 / 隐藏都走同一份判定 —— 各写一份,新加标签时只会想起改一处;
//  · 手机与电脑各有一套落点 —— **分开钉**,合成 `some` 的话删掉一端照样绿(纪律 ②⁷);
//  · 每页恰好一个 h1,且只在外框里。

function sh(cmd: string): string {
  return execSync(cmd, { encoding: 'utf8', shell: '/bin/bash' }).trim();
}

/** 去注释,避免「注释里提了一嘴」被当成真实现。 */
function codeOf(path: string): string {
  return readFileSync(path, 'utf8')
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
}

const NAV = 'src/components/aurora/PromoNav.tsx';
const ROUTES = 'src/components/aurora/promoRoutes.ts';
const LAYOUT = 'src/app/(promo)/layout.tsx';

// ── ① 过滤口径:喂真实开关组合 ──────────────────────────────────────────────

const ALL_ON = { checkinEnabled: true, vipEnabled: true, luckywheelEnabled: true, chohanEnabled: true };
const GAMES_OFF = { luckywheelEnabled: false, chohanEnabled: false };

test('标签全开:恰好七项,顺序为 活动 · 签到 · 返水 · VIP · 奖金 · 幸运转盘 · 猜单双(D-8;两款小游戏 2026-09-19 加)', { todo: 'PO 2026-09-24 定先不拦:远端同事 18c6449f 加「福利刮刮乐」演示入口所致(演示页、租户关不掉),照跑照报、不判红(ADR-54)' }, () => {
  const tabs = visiblePromoTabs(ALL_ON);
  assert.deepEqual(tabs.map((t) => t.label), ['活动', '签到', '返水', 'VIP', '奖金', '幸运转盘', '猜单双']);
  assert.deepEqual(tabs.map((t) => t.href), ['/promotions', '/checkin', '/rebate', '/vip', '/bonus', '/minigames/luckywheel', '/minigames/chohan']);
});

test('两款小游戏的标签各跟各的开关(逐款各钉一条)', { todo: 'PO 2026-09-24 定先不拦:远端同事 18c6449f 加「福利刮刮乐」演示入口所致(演示页、租户关不掉),照跑照报、不判红(ADR-54)' }, () => {
  assert.deepEqual(visiblePromoTabs({ ...ALL_ON, chohanEnabled: false }).map((t) => t.key).slice(-1), ['luckywheel'], '关猜单双后转盘也跟着没了 / 猜单双还在');
  assert.deepEqual(visiblePromoTabs({ ...ALL_ON, luckywheelEnabled: false }).map((t) => t.key).slice(-1), ['chohan'], '关转盘后猜单双也跟着没了 / 转盘还在');
  assert.deepEqual(visiblePromoTabs({ ...ALL_ON, ...GAMES_OFF }).map((t) => t.href), ['/promotions', '/checkin', '/rebate', '/vip', '/bonus']);
});

test('游戏标签点了就离开优惠中心:直达游戏页、不算优惠页、永远不是「当前标签」', () => {
  for (const code of ['luckywheel', 'chohan']) {
    const href = `/minigames/${code}`;
    const tab = PROMO_TABS.find((t) => t.href === href);
    assert.ok(tab?.leaves, `${href} 没标成「离开优惠中心」`);
    assert.ok(!isPromoPath(href), `${href} 被算成优惠页 —— 手机顶栏会被隐藏、底部「优惠」会亮`);
    assert.equal(promoTabOf(href), null, `${href} 被当成当前标签`);
    assert.ok(isBettingPath(href), `${href} 不是沉浸页了 —— 游戏页会带着顶栏和底部 Tab`);
  }
});

test('租户关签到:「签到」整项消失,其余顺序不变', { todo: 'PO 2026-09-24 定先不拦:远端同事 18c6449f 加「福利刮刮乐」演示入口所致(演示页、租户关不掉),照跑照报、不判红(ADR-54)' }, () => {
  const hrefs = visiblePromoTabs({ checkinEnabled: false, vipEnabled: true, ...GAMES_OFF }).map((t) => t.href);
  assert.deepEqual(hrefs, ['/promotions', '/rebate', '/vip', '/bonus']);
});

test('租户关 VIP:「VIP」整项消失,「返水」仍在(返水开关与 VIP 已解耦)', { todo: 'PO 2026-09-24 定先不拦:远端同事 18c6449f 加「福利刮刮乐」演示入口所致(演示页、租户关不掉),照跑照报、不判红(ADR-54)' }, () => {
  const hrefs = visiblePromoTabs({ checkinEnabled: true, vipEnabled: false, ...GAMES_OFF }).map((t) => t.href);
  assert.deepEqual(hrefs, ['/promotions', '/checkin', '/rebate', '/bonus']);
});

test('两个都关:只剩活动 · 返水 · 奖金', { todo: 'PO 2026-09-24 定先不拦:远端同事 18c6449f 加「福利刮刮乐」演示入口所致(演示页、租户关不掉),照跑照报、不判红(ADR-54)' }, () => {
  const hrefs = visiblePromoTabs({ checkinEnabled: false, vipEnabled: false, ...GAMES_OFF }).map((t) => t.href);
  assert.deepEqual(hrefs, ['/promotions', '/rebate', '/bonus']);
});

// ── ② 地址判定源自导航表 ─────────────────────────────────────────────────────

test('isPromoPath 认那五个标签 + 登记过的子页,集合由两张表推出', () => {
  // 2026-09-12:优惠中心有了**不占标签位的子页**(`/rebate/detail`,PO 批)。
  // 集合仍然是**推出来的**,只是源从一张表变成两张 —— 手抄的那份不会跟着菜单变。
  assert.deepEqual(
    [...PROMO_PATHS].sort(),
    // 2026-09-19:点了就离开优惠中心的标签(两款小游戏,`leaves`)不算优惠页 —— 仍是从导航表推出,只是多一道过滤。
    [...PROMO_TABS.filter((t) => !t.leaves).map((t) => t.href), ...PROMO_SUBPAGES.map((s) => s.href), ...MOBILE_PROMO_EXTRA_TABS.map((t) => t.href)].sort(),
  );
  for (const p of ['/promotions', '/checkin', '/rebate', '/vip', '/bonus']) assert.ok(isPromoPath(p), `${p} 应属于优惠中心`);
  for (const p of ['/', '/account', '/referral', '/wallet', '/rebate/x', '/vipx']) assert.ok(!isPromoPath(p), `${p} 不该属于优惠中心`);
  assert.match(codeOf(ROUTES), /new Set\(\[\s*\.\.\.PROMO_TABS\.filter\(\(t\) => !t\.leaves\)\.map/, '地址集合不是由导航表推出的 —— 手抄的那份不会跟着菜单变');
  assert.equal(promoTabOf('/rebate')?.label, '返水');
  assert.equal(promoTabOf('/account'), null);
});

test('子页:属于优惠中心 · 高亮落到父标签 · 但**不占标签位**(三条一起,少一条就会写反)', () => {
  assert.ok(isPromoPath('/rebate/detail'), '子页不算优惠中心 —— 移动端顶栏会冒出来、底部 Tab 不亮');
  assert.ok(!isPromoPath('/rebate/detail/x'), '子页判定成了前缀匹配 —— 将来同名开头的地址会被误伤');
  assert.equal(promoTabOf('/rebate/detail')?.key, 'rebate', '子页没让父标签亮 —— 五个标签一个都不亮');
  assert.ok(!PROMO_TABS.some((t) => t.href === '/rebate/detail'), '子页进了标签表 —— 优惠中心会多出第六个标签');
  // **标题走另一条判定**:用 promoTabOf 的话 h1 会写成「优惠 · 返水」,而这一页叫「返水明细」。
  assert.equal(promoSubpageOf('/rebate/detail')?.label, '返水明细');
  assert.equal(promoSubpageOf('/rebate'), null, '一级页被当成了子页 —— 它会长出返回箭头、丢掉标签行');
});

// 落点**各钉一条**:底部 Tab 高亮 · 顶栏高亮。
// 勘误(2026-09-21 NFGG,PO 2026-09-22 确认):原来还有第三处「移动端顶栏隐藏」——
// 优惠中心五页在手机上整页不渲染顶栏(2026-07-27 起,与个人中心同一档)。
// 设计稿每一页都画着品牌顶栏,那一档整条退役,这一条随之退休(守卫退休条款 ①)。
// `isPromoPath` 本身没有退役,它仍是下面两处高亮的单源。
for (const [label, file] of [
  ['底部 Tab「活动」的高亮', 'src/components/aurora/MobileTabBarClient.tsx'],
  ['顶栏「优惠」的高亮', 'src/components/aurora/CategoryBarClient.tsx'],
] as const) {
  test(`${label}走 isPromoPath(与导航表同源)`, () => {
    assert.match(codeOf(file), /isPromoPath\(pathname\)/, `${label}没用共享判定 —— 五个地址里总会漏掉几个`);
  });
}

test('吸顶容器不许再按「是不是优惠中心」藏顶栏(那一档已退役)', () => {
  assert.ok(!/isPromoPath/.test(codeOf('src/components/aurora/StickyChrome.tsx')),
    '吸顶容器又按 isPromoPath 藏顶栏了 —— 手机优惠中心会重新丢掉品牌顶栏');
});

// ── ③ 入口文案:两端都叫「优惠」(D-1),各一条 ───────────────────────────────

test('底部 Tab 那一项叫「活动」,顶栏那一项仍叫「优惠」—— 两端刻意不同名,但落点是同一个', () => {
  // 勘误(2026-09-21 NFGG 手机端整体替换):底部 Tab 那一项**由「优惠」改名「活动」**(设计稿 `tabbarHtml`)。
  // 地址没变(`/promotions`),高亮判定也没变(`isPromoPath`)—— 改的只是标签上那两个字。
  // 桌面顶栏仍叫「优惠」:它进的是优惠中心的五个标签,不只是活动那一档(2026-09-11 PO 把它从「活动」改回「优惠」)。
  // **两处各钉一条**:合成「至少有一处叫得对」的话,改错其中一处照样绿。
  const tab = regionFrom(codeOf('src/components/aurora/MobileTabBarClient.tsx'), '<Link href="/promotions"', '</Link>', '底部 Tab 优惠项');
  assert.match(tab, /<\/span>活动\s*$/, '底部 Tab 那一项不叫「活动」了');
  assert.doesNotMatch(tab, /优惠/, '底部 Tab 那一项又出现了「优惠」—— 手机按设计稿叫「活动」');
  // 落点与高亮判定一个字没动
  assert.match(tab, /isPromoPath\(pathname\)/, '底部 Tab 的高亮不再走 isPromoPath —— 优惠中心五个地址上会只亮其中一个');
  assert.match(codeOf('src/components/aurora/CategoryBarClient.tsx'), /优惠/, '桌面顶栏那一项不叫「优惠」了');
});

test('顶栏那一项叫「优惠」', () => {
  const src = codeOf('src/components/aurora/CategoryBarClient.tsx');
  const link = regionFrom(src, 'href="/promotions"', '</Link>', '顶栏优惠项');
  assert.match(link, /<GiftOutlined \/>\s*优惠\s*$/, '顶栏那一项不叫「优惠」了 —— 两端要同名');
});

// ── ④ 一个 h1,只在外框里 ─────────────────────────────────────────────────────

test('优惠中心的页面不自己写 h1、不用个人中心页头(那个页头带着回「我的」的箭头)', () => {
  const files = sh(`find 'src/app/(promo)' -name '*.tsx' | sort`).split('\n').filter(Boolean);
  assert.ok(files.length >= 10, `只找到 ${files.length} 个文件,find 多半没匹配上 —— 守卫会空转`);
  assert.ok(files.includes('src/app/(promo)/rebate/RebateCenter.tsx'), '扫描面里没有返水中心 —— 守卫多半在空转');
  const rogue = files.filter((f) => f !== LAYOUT && /<h1\b|<MemberHeader/.test(codeOf(f)));
  assert.deepEqual(rogue, [], `这些页面自己写了大标题或用了个人中心页头:${rogue.join(' · ')}`);
});

test('外框里恰好一个 h1(手机与电脑共用同一个元素)', () => {
  const n = (codeOf(NAV).match(/<h1\b/g) ?? []).length;
  assert.equal(n, 1, `外框里有 ${n} 个 h1 —— 两个各藏一个的话读屏可能读到两次`);
});

// ── ⑤ 两套落点的断点与底部 Tab 同源(lg),分开钉 ─────────────────────────────

test('手机横排:lg 起隐藏,吸顶', () => {
  const row = regionFrom(codeOf(NAV), 'function PromoTabRow(', 'function PromoRail(', '手机横排');
  // 勘误(2026-09-21 NFGG):手机那一行**不再吸顶**(设计稿:标签行可横滑、不吸顶,
  // 吸顶的是品牌顶栏)。原来钉「sticky」那一半随之退休;`lg:hidden` 那一半没变。
  assert.match(row, /<nav aria-label="优惠" className="[^"]*\blg:hidden\b/, '手机横排没有限定成「lg 起隐藏」');
  assert.doesNotMatch(row, /\bsticky\b/, '手机标签行又吸顶了 —— 设计稿里吸顶的是品牌顶栏,两条一起吸会占掉两行');
  assert.match(row, /au-chiprow/, '手机横排没有用单行横滑 —— 放不下时会换行或把文档撑宽');
});

test('手机小游戏入口:静止轻点主动导航,横滑手势不误跳', () => {
  const nav = codeOf(NAV);
  const link = regionFrom(nav, 'function PromoGameLink(', 'export function PromoShell(', '手机小游戏链接');
  assert.match(link, /event\.pointerType === 'mouse'/, '鼠标没有继续走原生链接');
  assert.match(link, /PROMO_GAME_TAP_SLOP_PX \* PROMO_GAME_TAP_SLOP_PX/, '没有用位移阈值区分轻点与横滑');
  assert.match(link, /router\.push\(item\.href\)/, '触摸轻点没有直接导航,滚动容器仍可能吞 click');
  assert.match(link, /onPointerCancel=/, '触摸被浏览器取消后仍可能误跳');
});

test('演示租户 seed 开箱启用两款小游戏,且合并已有 config', () => {
  const seed = codeOf('prisma/seed.ts');
  assert.match(seed, /minigames: \{ luckywheel: true, chohan: true \}/, '新演示租户没有开启两款小游戏');
  assert.match(seed, /\.\.\.tenantConfig[\s\S]*minigames: \{ \.\.\.minigames, luckywheel: true, chohan: true \}/,
    '已有演示租户不是合并配置 —— 重跑 seed 会丢掉本地品牌配置');
});

test('电脑竖栏:lg 以下隐藏,lg 起显示并吸顶', () => {
  const rail = regionFrom(codeOf(NAV), 'function PromoRail(', 'export function PromoIntro(', '电脑竖栏');
  assert.match(rail, /<nav aria-label="优惠" className="[^"]*\bhidden\b[^"]*\blg:sticky\b[^"]*\blg:flex\b/, '电脑竖栏不是「lg 以下隐藏 + lg 起吸顶显示」');
});

// ── ⑥ 角标:手机只画圆点(D-11),电脑带金额 —— 两端各一条 ───────────────────

test('手机横排的角标只画圆点,金额只进读屏文字(D-11)', () => {
  const row = regionFrom(codeOf(NAV), 'function PromoTabRow(', 'function PromoRail(', '手机横排');
  const shown = (row.match(/\{b\.text\}/g) ?? []).length;
  assert.equal(shown, 1, `手机横排出现了 ${shown} 处角标文字`);
  assert.match(row, /<span className="sr-only">\{b\.text\}<\/span>/, '手机横排把角标金额画出来了 —— 375 屏上会把最后一个标签挤出去');
});

test('电脑竖栏的角标带金额(返水可领挂在「返水」、奖金锁定挂在「VIP」)', () => {
  // 勘误(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop 第 8 条):原来钉「配色与个人中心菜单同一份」(`badgeStyle`)。
  // 电脑竖栏照原型换了样式(原型 `.pnav .bd` 金色小牌),「签到」「奖金」两项也不再进竖栏 ——
  // 奖金并进了 VIP,所以锁定额那句角标跟着挂到「VIP」上。承重的「电脑端写出金额」一条没变,两处各钉一条。
  const rail = regionFrom(codeOf(NAV), 'function PromoRail(', 'export function PromoIntro(', '电脑竖栏');
  assert.match(rail, /<span className="pc-pnav-bd">\{b\.text\}<\/span>/, '电脑竖栏没有显示返水可领金额');
  assert.match(rail, /const vipBadge = promoTabBadge\('bonus', badges\)/, '奖金锁定额没有取共享的角标口径');
  assert.match(rail, /t\.key === 'vip' && vipBadge && <span className="pc-pnav-lv">\{vipBadge\.text\}<\/span>/, '「VIP」那一项没有挂奖金锁定额');
});

test('电脑竖栏照原型:签到 / 奖金不进竖栏;四个演示页使用共享导航;返水下挂「返水明细」', () => {
  // PRD 2026-09-23-pc-nfgg-desktop §-1 第 8、9 条。逐条各钉(纪律 ②⁷)。
  const rail = regionFrom(codeOf(NAV), 'function PromoRail(', 'export function PromoIntro(', '电脑竖栏');
  assert.match(rail, /if \(t\.leaves \|\| t\.key === 'checkin' \|\| t\.key === 'bonus'\) return null;/, '签到 / 奖金又回到了电脑竖栏');
  assert.match(rail, /MOBILE_PROMO_EXTRA_TABS\.map\(\(item\) => \(/, '电脑四个演示入口没复用共享导航表');
  assert.match(rail, /<Link key=\{item\.href\} href=\{item\.href\} className="pc-pnav-item" data-active=\{activeKey === item\.key\}>/, '电脑演示入口没有进入对应页面或选中态');
  assert.match(rail, /<Link href=\{rebateDetailHref\(\)\} className="pc-pnav-item pc-pnav-sub"/, '返水下面没有挂「返水明细」');
  // 两款小游戏是真链接,且只来自按开关滤过的 tabs
  assert.match(rail, /const games = tabs\.filter\(\(t\) => t\.leaves\)/, '小游戏入口不是从滤过开关的标签里取的');
  // `/bonus` 让 VIP 亮
  assert.match(rail, /current\?\.key === 'bonus' \? 'vip'/, '/bonus 直链上电脑竖栏没让「VIP」亮');
});

test('角标只在有数时出现,文案用服务端格式化好的值', () => {
  const b = { checkinAvailable: true, rebateClaimable: '$12.40', lockedBonus: '$50.00' };
  assert.deepEqual(promoTabBadge('checkin', b), { text: '今日可签', tone: 'accent' });
  assert.deepEqual(promoTabBadge('rebate', b), { text: '可领 $12.40', tone: 'accent' });
  assert.deepEqual(promoTabBadge('bonus', b), { text: '锁定 $50.00', tone: 'muted' });
  assert.equal(promoTabBadge('promotions', b), null);
  assert.equal(promoTabBadge('vip', b), null);
  const none = { checkinAvailable: false, rebateClaimable: null, lockedBonus: null };
  for (const k of ['checkin', 'rebate', 'bonus'] as const) assert.equal(promoTabBadge(k, none), null, `${k} 没数也挂了角标`);
  assert.equal(promoTabBadge('rebate', null), null, '未登录也挂了角标');
});

// ── ⑦ 外框取数:租户来源与角标来源 ──────────────────────────────────────────

test('外框的租户来源:登录用会话,未登录用 Host', () => {
  const src = codeOf(LAYOUT);
  assert.match(src, /user\s*\?\s*await tenantById\(user\.tenantId\)\s*:\s*await resolveTenant\(\)/,
    '外框的租户不是「登录用会话、未登录用 Host」—— 那是隔离规则里仅有的两条合法渠道');
});

test('外框真的由 (promo)/layout 渲染(导航表在、组件没人渲染 = 入口静默消失)', () => {
  assert.match(codeOf(LAYOUT), /<PromoShell flags=\{flags\} badges=\{badges\}/, '(promo)/layout 没有渲染优惠中心外框');
});

test('个人中心菜单与头像菜单不再列优惠四项,推广返佣两处都还在(D-3 / D-5)', () => {
  const menu = regionFrom(codeOf('src/components/aurora/MemberMenu.tsx'), 'export const MEMBER_NAV', 'export function', '个人中心导航表');
  for (const h of ['/bonus', '/rebate', '/vip', '/checkin']) {
    assert.ok(!menu.includes(`'${h}'`), `个人中心菜单又列了 ${h} —— 它在优惠中心,顶栏 / 底部 Tab 一步就到`);
  }
  assert.match(menu, /'\/referral'/, '推广返佣不在个人中心菜单了 —— 它留在「我的」(D-3)');

  const um = regionFrom(codeOf('src/components/aurora/UserMenu.tsx'), 'const MENU', '];', '头像菜单');
  for (const h of ['/bonus', '/rebate', '/vip']) {
    assert.ok(!um.includes(`'${h}'`), `头像菜单又列了 ${h} —— 顶栏「优惠」就在旁边,一屏两处`);
  }
  assert.match(um, /'\/referral'/, '头像菜单里没有推广返佣了');
});

test('外框角标只取 memberBadges,不自己算', () => {
  const src = codeOf(LAYOUT);
  assert.match(src, /await memberBadges\(tenant, user\.id\)/, '外框没有复用 memberBadges —— 角标与目标页各算一次必漂');
  assert.doesNotMatch(src, /prisma\./, '外框自己查库算角标了');
});

// ── ⑧ 推广佣金提醒(PRD §3.6):「可领」只有一个口径,接口与待办都吃它 ────────────

import { referralClaimOf } from '../src/lib/referrals';

test('推广佣金可领口径:任一币种够门槛即可领,美元那格只给展示', () => {
  assert.deepEqual(referralClaimOf([{ currency: 'USD', balance: 500n }], 100n), { claimable: true, pendingUsdCents: 500n });
  assert.deepEqual(referralClaimOf([{ currency: 'USD', balance: 99n }], 100n), { claimable: false, pendingUsdCents: 99n });
  assert.deepEqual(referralClaimOf([{ currency: 'USD', balance: 100n }], 100n), { claimable: true, pendingUsdCents: 100n }, '恰好等于门槛也要能领(与领取接口同口径)');
  // 可领却来自别的币种、美元那格是 0:待办要说「可领」但不写 $0.00
  assert.deepEqual(referralClaimOf([{ currency: 'USDT', balance: 500n }], 100n), { claimable: true, pendingUsdCents: 0n });
  assert.deepEqual(referralClaimOf([], 100n), { claimable: false, pendingUsdCents: 0n });
});

test('推广页接口与「我的」待办吃同一个口径,各一条', () => {
  const route = codeOf('src/app/api/account/referrals/route.ts');
  assert.match(route, /const claim = referralClaimOf\(pending, minClaim\)/, '推广页接口没用共享口径');
  assert.match(route, /claimable: claim\.claimable/, '推广页接口的 claimable 不是共享口径给的');
  assert.doesNotMatch(route, /claimable:\s*pending\.some/, '推广页接口又自己算了一遍可领');

  const badges = codeOf('src/lib/memberBadges.ts');
  assert.match(badges, /referralClaimSummary\(tenant, userId\)/, '「我的」角标数据没用共享口径取推广佣金');
  const summary = regionFrom(codeOf('src/lib/referrals.ts'), 'export async function referralClaimSummary(', 'export class ReferralClaimError', '推广佣金汇总');
  assert.match(summary, /referralClaimOf\(/, 'referralClaimSummary 没走纯口径函数');
});

test('「我的」待办有推广佣金那一条,可领但美元为 0 时不写金额', () => {
  const page = codeOf('src/app/(member)/account/page.tsx');
  const block = regionFrom(page, 'if (badges.referralClaimable) {', '\n    }', '推广佣金待办');
  assert.match(block, /href: '\/referral'/, '推广佣金待办没指向推广页');
  assert.match(block, /badges\.referralPendingCents > 0n \? `推广佣金可领 \$\{usd\(badges\.referralPendingCents\)\}` : '推广佣金可领'/,
    '推广佣金待办没有「美元为 0 时不写金额」那一支 —— 会对玩家说「可领 $0.00」');
});
