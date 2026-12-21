import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { V2SurfacesProvider, type V2Member } from '../src/components/v2/common/V2Surfaces';
import { HomePage, HomeWideBackdrop } from '../src/components/v2/pages/home/HomePage';
import { HomeMobile, type HomeMobileProps } from '../src/components/v2/pages/home/HomeMobile';
import { HomeWide } from '../src/components/v2/pages/home/HomeWide';
import {
  AWARDS_EMPTY_TEXT, AWARDS_FAILED_TEXT, fetchAwards, formatMultiplier, toAwardCards, unreadBadgeText, unreadLabel,
  type V2AwardsState, type V2FeedItem,
} from '../src/components/v2/pages/home/awards';
import { formatUsd } from '../src/lib/money';
import { repoFiles } from './scanFiles';

// /v2 首页(P2)。渲染断言用 react-dom/server 直出(首渲染 = 服务端直出 = 水合首帧;`useEffect` 不跑,
// 所以这里看到的就是「首渲染给确定的空态」那一帧)。浏览器侧取数(近期获奖 / 未读数)的接线另用源码断言钉。

(globalThis as { React?: typeof React }).React = React;

const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/[^\n'"`]*$/gm, '');

const MEMBER: NonNullable<V2Member> = { username: 'p2-fixture-user', balance: '$1,234.50' };

/** 外壳给页面的那层:路由上下文(`V2SurfacesProvider` 要 `useRouter`)+ 会话。路由方法都不会在直出里被调到。 */
function renderHomePage(member: V2Member): string {
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  return renderToStaticMarkup(
    createElement(AppRouterContext.Provider, { value: router as never },
      createElement(V2SurfacesProvider, { member, wide: null, children: createElement(HomePage, { banners: [], notice: null }) })),
  );
}

const mobile = (p: Partial<HomeMobileProps> = {}) => renderToStaticMarkup(createElement(HomeMobile, {
  member: null, banners: [], awards: { kind: 'loading' }, awardsPaused: false, unread: 0, notice: null, ...p,
}));

/** 金额带小数分位与千分位:直接拼 `$` + 小数串得 `$12345.6`,`formatUsd` 得 `$12,345.60` —— 两者必然不同。 */
const FEED: V2FeedItem[] = [
  { id: 'r1', game: 'Dice', gameCode: 'dice', player: 'p2***', currency: 'USD', bet: '200.00', payout: '12345.6', multiplier: 61.728 },
  { id: 'r2', game: 'Limbo', gameCode: 'limbo', player: 'ab***', currency: 'USD', bet: '1.5', payout: '75', multiplier: 50 },
];

// ── 访客 / 已登录 ─────────────────────────────────────────────────────────

test('未登录显示 guest 版:登录 / 注册入口在,没有用户卡与消息入口', () => {
  const html = renderHomePage(null);
  assert.match(html, /data-screen="guest"/, '未登录没渲染 guest 版');
  assert.ok(html.includes('您当前尚未登录'), 'guest 版缺「您当前尚未登录」');
  assert.match(html, /data-action="login"/);
  assert.match(html, /data-action="register"/);
  assert.ok(!html.includes('data-action="info/消息"'), '访客不该有消息入口');
  assert.ok(!html.includes('data-screen="home"'));
});

test('已登录显示 home 版:用户名与余额来自外壳的会话(member),不是演示数据', () => {
  const html = renderHomePage(MEMBER);
  assert.match(html, /data-screen="home"/, '已登录没渲染 home 版');
  assert.ok(!html.includes('data-screen="guest"'), '已登录还渲染了 guest 版');
  assert.ok(html.includes('>p2-fixture-user<'), 'home 版没显示会话里的用户名');
  assert.ok(html.includes('>$1,234.50<'), 'home 版没显示会话里的余额(外壳已按 money.ts 换算好的展示串)');
  assert.ok(!html.includes('您当前尚未登录'));
  for (const demo of ['VIP0', '¥', 'W国际用户001', '2,132,124', '{用户名}', '{余额}']) {
    assert.ok(!html.includes(demo), `home 版里出现了演示 / 占位文字「${demo}」`);
  }
});

test('已登录、余额读失败:显示占位「—」,不写一个假的 $0.00', () => {
  const html = mobile({ member: { username: 'u', balance: null } });
  assert.ok(html.includes('>—<'));
  assert.ok(!html.includes('$0.00'));
});

// ── 横幅取数只调 bannerSlides(T02c,D-675 ④)────────────────────────────

test('横幅取数:首页与宽屏登录背后都调 loadV2BannerSlides,它只走 getEnabledBanners → bannerSlides,不再整份调 loadHomePage', () => {
  const page = code(readFileSync('src/app/v2/page.tsx', 'utf8'));
  assert.ok(!/loadHomePage/.test(page), '首页还在调整份 loadHomePage');
  assert.match(page, /const slides = await loadV2BannerSlides\(\);/);
  const helper = code(readFileSync('src/components/v2/pages/home/homeBanners.ts', 'utf8'));
  assert.match(helper, /const tenant = await resolveTenant\(\);\s+if \(!tenant\) return \[\];/, '租户不是只信 Host');
  assert.match(helper, /return bannerSlides\(await getEnabledBanners\(tenant\.id\)\)\.map\(\(b\) => \(\{ href: b\.href, mobile: b\.mobLight, desk: b\.deskLight \}\)\);/);
  assert.match(helper, /catch \(e\) \{\s+console\.warn\('\[home\] Banner 取数失败/, '取失败没留声音');
  assert.ok(!/loadHomePage/.test(helper));
  for (const f of ['src/app/v2/(auth)/login/page.tsx', 'src/app/v2/(auth)/register/page.tsx']) {
    assert.match(code(readFileSync(f, 'utf8')), /const slides = await loadV2BannerSlides\(\);/, `${f} 没用同一份横幅取数`);
  }
  // 客户端组件不许 import 它(会把 prisma 带进浏览器包)
  for (const f of repoFiles(/^src\/components\/v2\/.*\.tsx?$/)) {
    if (/^'use client'/.test(readFileSync(f, 'utf8'))) assert.ok(!/homeBanners/.test(readFileSync(f, 'utf8')), `${f} 是客户端组件却引了 homeBanners`);
  }
});

test('横幅取数:src/lib/homePage.ts 只多了一个 export,bannerSlides 照旧缺图跳过、没配链接给 #、四张图回退链', async () => {
  const { bannerSlides } = await import('../src/lib/homePage');
  type Row = Parameters<typeof bannerSlides>[0][number];
  const row = (p: Partial<Row>) => ({ imageDeskLightId: null, imageDeskDarkId: null, imageMobLightId: null, imageMobDarkId: null, ctaHref: null, ...p }) as Row;
  const out = bannerSlides([
    row({ imageDeskLightId: 'dl', ctaHref: '/promotions' }),
    row({ imageDeskLightId: null, imageMobLightId: 'ml' }), // 缺桌面亮色 → 跳过
    row({ imageDeskLightId: 'dl2', imageMobLightId: 'ml2', ctaHref: '  ' }),
  ]);
  assert.deepEqual(out.map((b) => [b.href, b.deskLight, b.mobLight]), [
    ['/promotions', '/api/games/image/dl', '/api/games/image/dl'],
    ['#', '/api/games/image/dl2', '/api/games/image/ml2'],
  ]);
});

// 勘误(X12 · D-712):原判定「宽屏登录背后的首页只在外壳判定宽屏时渲染,手机 / 未判定时什么都不出」(手机登录卡在 #stage、背后空白,D-678 ①)
// 被 PO 推翻(§7 Q11 5①B:手机也照设计稿盖在首页上),因为 D-678 ① 只是指挥官当时为赶进度接受的做法,PO 定一切以新设计稿为准(D-673 ⑦)。
// 新期望:登录 / 注册背后的首页由 AuthHomeBehind 按外壳 wide 二选一 —— 宽屏仍是 HomeWideBackdrop(它本身照旧只在宽屏出,首帧 null),
// 手机 / 未判定时是手机首页 HomeMobile(behind),服务端直出即有。横幅仍只有页面那一份服务端取数。
test('登录 / 注册背后的首页:宽屏是 HomeWideBackdrop(只在宽屏出),手机 / 未判定时是手机首页 HomeMobile;横幅同一份服务端取数', () => {
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  for (const wide of [null, false, true]) {
    const html = renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never },
      createElement(V2SurfacesProvider, { member: null, wide, children: createElement(HomeWideBackdrop, { banners: [] }) })));
    // 直出里只有外壳的三层浮层挂载点;wide=true 时 V2Wide 首渲染也是 null(水合安全)
    assert.ok(!/pc-feature|home-board|data-screen/.test(html), `wide=${wide} HomeWideBackdrop 直出了首页内容`);
  }
  const src = code(readFileSync('src/components/v2/pages/home/HomePage.tsx', 'utf8'));
  const fn = src.slice(src.indexOf('export function HomeWideBackdrop'));
  assert.match(fn, /const awards = useAwards\(wide === true\);\s+if \(wide !== true\) return null;/, '手机也取了近期获奖或渲染了宽屏首页');
  assert.match(fn, /<V2Wide>\s*<HomeWide banners=\{banners\} awards=\{awards\} \/>\s*<\/V2Wide>/, '背后不是首页同一个 HomeWide');
  const behind = code(readFileSync('src/components/v2/pages/auth/AuthHomeBehind.tsx', 'utf8'));
  assert.match(behind, /if \(wide === true\) return <HomeWideBackdrop banners=\{banners\} \/>;/, '宽屏背后不是 HomeWideBackdrop');
  assert.match(behind, /<HomeMobile behind member=\{member\} banners=\{banners\} /, '手机背后不是首页同一个 HomeMobile');
  for (const f of ['src/app/v2/(auth)/login/page.tsx', 'src/app/v2/(auth)/register/page.tsx']) {
    const body = code(readFileSync(f, 'utf8'));
    assert.match(body, /const slides = await loadV2BannerSlides\(\);\s*return <V2AuthView mode="(?:login|register)" next=\{next\}(?: linkRef=\{ref\})? banners=\{slides\} \/>;/, `${f} 背后首页的横幅没用服务端那一份`);
    assert.match(body, /^import '@\/components\/v2\/pages\/home\/home\.css';$/m, `${f} 没引首页字号下限`);
    assert.match(body, /^import '@\/components\/v2\/pages\/auth\/auth\.css';$/m, `${f} 没引手机登录浮层的摆位样式`);
  }
});

test('占位页没了:/v2 首页不再是那行 8px 的「新版玩家前端」', () => {
  const src = readFileSync('src/app/v2/page.tsx', 'utf8');
  assert.ok(!src.includes('新版玩家前端</h1>'), '占位页还在');
  assert.match(src, /return <HomePage banners=\{slides\} notice=\{notice\} \/>;/);
});

// ── 横幅 ───────────────────────────────────────────────────────────────────

test('横幅:一张都没有 → 整块不渲染(旧首页同样做法),公告条照旧(已登录且有公告时,T09a)', () => {
  const html = mobile({ member: MEMBER, notice: { id: 'n1', title: 't', body: 'b' } });
  assert.ok(!html.includes('promo-banner'), '没有横幅却渲染了轮播框');
  assert.match(html, /data-action="info\/公告"/);
});

test('横幅:整图、点击去处用横幅自己的链接;没配链接(#)不可点;两张以上才有圆点与暂停', () => {
  const html = mobile({ banners: [
    { href: '/promotions', mobile: '/api/games/image/m1', desk: '/api/games/image/d1' },
    { href: '#', mobile: '/api/games/image/m2', desk: '/api/games/image/d2' },
  ] });
  assert.equal((html.match(/class="f25 banner-slide/g) ?? []).length, 2, '应有两张横幅');
  assert.ok(html.includes('src="/api/games/image/m1"') && html.includes('src="/api/games/image/m2"'), '手机横幅没用移动图');
  assert.match(html, /<a class="banner-hit"[^>]*href="\/promotions"/, '第一张(当前张)的点击去处不是它自己的链接');
  assert.equal((html.match(/class="banner-dot"/g) ?? []).length, 2);
  assert.match(html, /class="banner-play"/);
  assert.ok(!html.includes('banner-copy'), '横幅叠了字(M1 定整图不叠字)');

  const single = mobile({ banners: [{ href: '#', mobile: '/m', desk: '/d' }] });
  assert.ok(!single.includes('<a class="banner-hit"'), '没配链接的横幅变成了可点的链接');
  assert.ok(!single.includes('banner-dot'), '只有一张还画了圆点');
});

// 勘误(X9 · D-706,走查 #7):原判定「没有横幅时宽屏留一个空框保住两栏版面」(D-670 P2 #11)被 PO 推翻 ——
// 实机上是首页左上一块约 790×290 的空框,与后台 Banner 页「一条都没有时不显示」打架。改为**不画横幅框**,
// 右侧两张卡改成同一行等比铺满(收拢样式的断言在 test/v2HandsOnX9.test.ts「#7」两条)。
test('横幅(宽屏):桌面图;没有横幅时不画横幅框(D-706 推翻「留空框」)', () => {
  const html = renderToStaticMarkup(createElement(HomeWide, { banners: [{ href: 'https://example.com/x', mobile: '/m', desk: '/d1' }], awards: { kind: 'loading' } }));
  assert.match(html, /<a class="pc-slide"[^>]*href="https:\/\/example.com\/x"/);
  assert.ok(html.includes('src="/d1"'));
  const empty = renderToStaticMarkup(createElement(HomeWide, { banners: [], awards: { kind: 'loading' } }));
  assert.ok(!empty.includes('pc-hero'), '#7 没有横幅时宽屏首页还留着横幅空框(D-706:一条都没有时不显示)');
  assert.match(empty, /<div class="pc-feature-rail"[^>]*>[\s\S]*?class="pc-promo"[\s\S]*?class="pc-download"/, '#7 拿掉横幅框时把右侧两张卡也带走了');
});

// ── 六个分类入口 ───────────────────────────────────────────────────────────

test('分类入口:固定六项、顺序照设计稿,点击走外壳 games/<类>', () => {
  for (const member of [null, MEMBER]) {
    const html = mobile({ member });
    const got = [...html.matchAll(/data-action="(games\/[a-z]+)" role="button" tabindex="0" aria-label="([^"]+)"/g)].map((m) => `${m[2]}:${m[1]}`);
    assert.deepEqual(got, ['彩票:games/lottery', '视讯:games/live', '电子:games/slots', '体育:games/sports', '区块链:games/chain', '捕鱼:games/fish']);
  }
  const wide = renderToStaticMarkup(createElement(HomeWide, { banners: [], awards: { kind: 'loading' } }));
  const tiles = [...wide.matchAll(/data-action="(games\/[a-z]+)" class="pc-tile[^"]*"/g)].map((m) => m[1]);
  assert.deepEqual(tiles, ['games/lottery', 'games/live', 'games/slots', 'games/fish', 'games/sports', 'games/chain']);
});

// ── 近期获奖 ───────────────────────────────────────────────────────────────

test('近期获奖金额格式走 money.ts:$ 前缀 + 千分位 + 两位小数', () => {
  const cards = toAwardCards(FEED);
  assert.equal(cards[0].amount, '$12,345.60', '获奖金额没走 formatUsd');
  assert.notEqual(cards[0].amount, `$${FEED[0].payout}`, '测试数据没区分开「直接拼」与 money.ts');
  assert.equal(cards[0].bet, '$200.00');
  assert.equal(cards[1].amount, '$75.00');
  assert.equal(cards[1].bet, '$1.50');
  const html = mobile({ awards: { kind: 'ready', cards } });
  assert.ok(html.includes('>$12,345.60<'), '手机获奖卡没显示 money.ts 的金额');
  const wide = renderToStaticMarkup(createElement(HomeWide, { banners: [], awards: { kind: 'ready', cards } }));
  assert.ok(wide.includes('<small>$12,345.60</small>') && wide.includes('<b>$200.00</b>'), '宽屏获胜行金额没走 money.ts');
});

test('近期获奖:玩家名原样用接口打码后的值,倍数按两位小数显示', () => {
  const cards = toAwardCards(FEED);
  assert.equal(cards[0].player, 'p2***');
  assert.equal(cards[0].multiplier, '61.73X');
  assert.equal(cards[1].multiplier, '50X');
  assert.equal(formatMultiplier(0), '—');
  assert.equal(formatMultiplier(Number.NaN), '—');
  const html = mobile({ awards: { kind: 'ready', cards } });
  assert.ok(html.includes('>p2***<') && html.includes('>ab***<'));
  assert.ok(html.includes('<div class="f46"><p class="f48">Dice</p></div>') && html.includes('<div class="f46"><p class="f48">Limbo</p></div>'),
    '获奖卡缩略图位没放游戏名(接口不给图,裁定取 C)');
  assert.ok(!html.includes('2133****') && !html.includes('$123,409.00'), '搬了设计稿的演示获奖记录');
});

test('近期获奖:首渲染只有一份卡;放不下时才接第二份(只给滚动用,读屏与 Tab 都跳过)', () => {
  const html = mobile({ awards: { kind: 'ready', cards: toAwardCards(FEED) } });
  assert.equal((html.match(/class="f45"/g) ?? []).length, 2, '首渲染就接了第二份');
  const src = readFileSync('src/components/v2/pages/home/HomeMobile.tsx', 'utf8');
  assert.match(src, /setLoop\(!!el && cards\.length > 0 && el\.scrollWidth > el\.clientWidth \+ 1\)/, '第二份不是按「放不下」判的');
  assert.match(src, /\{loop \? cards\.map\(\(a\) => card\(a, true\)\) : null\}/);
  assert.match(src, /tabIndex=\{copy \? -1 : 0\}/);
  assert.match(src, /aria-hidden=\{copy \|\| undefined\}/);
});

test('近期获奖:首渲染(取数前)没有任何一句话,空列表与取失败各一句中文', () => {
  const loading = mobile({ awards: { kind: 'loading' } });
  assert.ok(!loading.includes(AWARDS_EMPTY_TEXT) && !loading.includes(AWARDS_FAILED_TEXT));
  assert.match(loading, /class="f43 horizontal awards"/, '取数前获奖块整块没了');
  const empty: V2AwardsState = { kind: 'ready', cards: [] };
  assert.ok(mobile({ awards: empty }).includes(`<p class="f48">${AWARDS_EMPTY_TEXT}</p>`));
  assert.ok(mobile({ awards: { kind: 'failed' } }).includes(`<p class="f48">${AWARDS_FAILED_TEXT}</p>`));
  const wideEmpty = renderToStaticMarkup(createElement(HomeWide, { banners: [], awards: empty }));
  assert.ok(wideEmpty.includes(AWARDS_EMPTY_TEXT));
});

test('近期获奖空态:那句话的样式选择器命中实际 DOM 结构(T08a:修前挂在 .f44 下,home.css 一条都不命中 → 375 下 8px 一字一行竖排)', () => {
  // home.css 里管获奖区 `.f48` 的规则,按「父级」取出:`.w2 .awards .f46>.f48` → f46;`.w2 .awards>.f48` → awards
  const css = readFileSync('src/components/v2/pages/home/home.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/^\.w2 \.awards(?: \.(f\d+))?>\.f48\{([^}]*)\}$/gm)].map((m) => ({ parent: m[1] ?? 'awards', body: m[2] }));
  const rule = rules.find((r) => r.parent === 'awards');
  assert.ok(rule, 'home.css 里没有管空态那句话的规则 `.w2 .awards>.f48`');
  // 28 设计像素 × 手机整页缩放 0.5 = 渲染 14px(≥ 12px 下限);与轨道等宽、单行
  assert.match(rule.body, /(^|;)font-size:28px(;|$)/, '空态字号不是 28 设计像素(渲染 14px)');
  assert.match(rule.body, /(^|;)width:100%(;|$)/, '空态没与轨道等宽');
  assert.match(rule.body, /(^|;)white-space:nowrap(;|$)/, '空态没钉单行');
  const states: Array<[V2AwardsState, string]> = [[{ kind: 'ready', cards: [] }, AWARDS_EMPTY_TEXT], [{ kind: 'failed' }, AWARDS_FAILED_TEXT]];
  for (const [awards, text] of states) {
    const html = mobile({ awards });
    // 紧挨在 <p class="f48">那句话</p> 前面的开标签 = 它的父级(前面是闭标签说明它不是谁的第一个孩子,也算不命中)
    const m = html.match(new RegExp(`<([a-z]+) class="([^"]*)"[^>]*><p class="f48">${text}</p>`));
    assert.ok(m, `空态「${text}」没有作为某个元素的第一个孩子渲染出来,找不到它的父级`);
    const parent = m[2].split(' ');
    assert.ok(m[1] === 'div' && parent.includes('awards'),
      `空态「${text}」的父级是 .${parent.join('.')},不是 home.css 选择器 \`.w2 .awards>.f48\` 要求的轨道 .awards —— 规则不命中,会落回 .f48 的 width:min-content + 16 设计像素(8px 竖排)`);
    assert.ok(!parent.includes('f44') && !html.includes(`<div class="f44"><p class="f48">${text}`), `空态「${text}」又挂回了卡片行 .f44`);
  }
});

test('近期获奖暂停钮:状态反映在 aria-pressed 与读屏名称上', () => {
  assert.match(mobile({ awardsPaused: false }), /data-action="toggle-awards" aria-label="暂停近期获奖滚动" aria-pressed="false"/);
  assert.match(mobile({ awardsPaused: true }), /data-action="toggle-awards" aria-label="继续近期获奖滚动" aria-pressed="true"/);
});

// T02c:请求收进 api.ts(`v2BigWinsFeed`),awards.ts 只做展示换算;取数时机不变(useEffect 里,首渲染不取)。
test('接线:近期获奖只从现有接口 /api/feed?big=1 取(api.ts v2BigWinsFeed),在 useEffect 里取(首渲染不取)', () => {
  const api = readFileSync('src/lib/v2/api.ts', 'utf8');
  assert.match(api, /return call<\{ feed: V2FeedItem\[\] \}>\('GET', '\/api\/feed\?big=1'/);
  const awards = readFileSync('src/components/v2/pages/home/awards.ts', 'utf8');
  assert.match(awards, /const r = await v2BigWinsFeed\(\);/);
  assert.ok(!/fetch\(/.test(awards), 'awards.ts 里还有自己的 fetch');
  const page = readFileSync('src/components/v2/pages/home/HomePage.tsx', 'utf8');
  assert.match(page, /useEffect\(\(\) => \{\n\s+if \(!enabled\) return;\n\s+let alive = true;\n\s+void fetchAwards\(\)/, 'fetchAwards 不在 useEffect 里');
  assert.match(page, /useState<V2AwardsState>\(\{ kind: 'loading' \}\)/, '获奖块的首渲染初值不是确定的 loading');
  assert.match(page, /const awards = useAwards\(true\);/, '首页本身没有无条件取近期获奖');
});

/** 换掉全局 fetch:按顺序回放响应,记下每次请求的地址。 */
function stubFetch(responses: Array<{ status: number; json: unknown } | 'network'>) {
  const calls: string[] = [];
  const original = globalThis.fetch;
  let i = 0;
  globalThis.fetch = (async (url: string | URL | Request) => {
    calls.push(String(url));
    const r = responses[Math.min(i++, responses.length - 1)];
    if (r === 'network') throw new TypeError('fetch failed');
    return new Response(JSON.stringify(r.json), { status: r.status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test('近期获奖取数(T02c 搬家后行为不变):成功 → 卡片走 money.ts;非数组 / 接口失败 / 网络断 → failed;都只请求一次', async () => {
  const cases: Array<[Array<{ status: number; json: unknown } | 'network'>, string]> = [
    [[{ status: 200, json: { ok: true, data: { feed: FEED } } }], 'ready'],
    [[{ status: 200, json: { ok: true, data: { feed: 'x' } } }], 'failed'],
    [[{ status: 200, json: { ok: true, data: null } }], 'failed'],
    [[{ status: 500, json: { ok: false, error: '服务暂时不可用' } }], 'failed'],
    [[{ status: 200, json: { ok: false, error: 'x' } }], 'failed'],
    [['network'], 'failed'],
  ];
  for (const [responses, kind] of cases) {
    const s = stubFetch([...responses, { status: 200, json: { ok: true, data: { feed: FEED } } }]);
    try {
      const r = await fetchAwards();
      assert.equal(r.kind, kind, JSON.stringify(responses));
      assert.deepEqual(s.calls, ['/api/feed?big=1'], '请求地址不对或失败后重试了');
      if (r.kind === 'ready') {
        assert.deepEqual(r.cards.map((c) => [c.amount, c.bet, c.multiplier]), [['$12,345.60', '$200.00', '61.73X'], ['$75.00', '$1.50', '50X']]);
      }
    } finally {
      s.restore();
    }
  }
});

// ── 消息未读角标 ───────────────────────────────────────────────────────────

test('消息角标:有未读才显示,数字与读屏名称跟着未读数;入口本身仍是 info/消息(外壳「暂未开放」)', () => {
  const none = mobile({ member: MEMBER, unread: 0 });
  assert.match(none, /data-action="info\/消息" role="button" tabindex="0" aria-label="消息"/);
  assert.match(none, /class="f136 unread-badge" hidden=""/, '没有未读也显示了角标');
  const three = mobile({ member: MEMBER, unread: 3 });
  assert.match(three, /aria-label="消息，3 条未读"/);
  assert.ok(!/class="f136 unread-badge" hidden/.test(three), '有未读却隐藏了角标');
  assert.match(three, />3<\/p>/);
  assert.equal(unreadBadgeText(120), '99+');
  assert.equal(unreadLabel(1), '消息，1 条未读');
});

test('接线:未读数走 v2Notifications,只在已登录时取', () => {
  const page = readFileSync('src/components/v2/pages/home/HomePage.tsx', 'utf8');
  assert.match(page, /if \(!loggedIn\) \{ setUnread\(0\); return; \}\n\s+let alive = true;\n\s+void v2Notifications\(\)/);
});

// ── 结构约定 ───────────────────────────────────────────────────────────────

test('结构:不画底栏(外壳 Dock 画)、不画页脚 / 合作伙伴条、不搬示意二维码与假状态栏', () => {
  for (const member of [null, MEMBER]) {
    const html = mobile({ member, awards: { kind: 'ready', cards: toAwardCards(FEED) } });
    for (const bad of ['bottom-nav', 'partner', 'pc-footer', '26995', 'demoqr', '7482f.svg', 'd50b7.svg', '合作伙伴']) {
      assert.ok(!html.includes(bad), `首页手机画面里出现了「${bad}」`);
    }
  }
});

test('结构:首页文件里没有旧站撞名类、没有自写「暂未开放」、没有首渲染取浏览器值', () => {
  const files = repoFiles(/^src\/components\/v2\/pages\/home\/.*\.tsx?$/);
  assert.ok(files.includes('src/components/v2/pages/home/HomeMobile.tsx') && files.includes('src/components/v2/pages/home/HomeWide.tsx'), '扫描面塌了');
  for (const f of files) {
    const src = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');
    assert.ok(!/["'\s]pc-(?:empty|footer)["'\s]/.test(src), `${f} 用了旧站撞名类`);
    assert.ok(!src.includes('暂未开放'), `${f} 自己写了「暂未开放」(该走 comingSoon.ts)`);
    assert.ok(!/localStorage|sessionStorage|Math\.random|Date\.now/.test(src), `${f} 读了浏览器值 / 随机数`);
    assert.ok(!/parseFloat|toLocaleString/.test(src), `${f} 用浮点或 toLocaleString 处理了金额`);
  }
});

test('格式化口径只有一份:首页文件不自己拼 $', () => {
  for (const f of repoFiles(/^src\/components\/v2\/pages\/home\/.*\.tsx?$/)) {
    const src = readFileSync(f, 'utf8');
    assert.ok(!/\$\$\{|['"]\$['"]\s*\+/.test(src), `${f} 自己拼了 $`);
  }
  assert.equal(formatUsd('12345.6'), '$12,345.60');
});

test('字号下限:设计稿里渲染不到 12px 的两处(未读数 / 宽屏下载卡小字)由首页样式抬到 12px(口号那条随口号删除,T09a)', () => {
  const css = readFileSync('src/components/v2/pages/home/home.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = css.split('\n').map((l) => l.trim()).filter(Boolean);
  assert.deepEqual(rules, [
    '.w2 .home-board .unread-badge .f138{font-size:24px}',
    '.w2 .awards .f46{display:flex;align-items:center;justify-content:center;padding:0 12px;background-color:#fff}',
    '.w2 .awards .f46>.f48{width:100%;min-width:0;font-size:28px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.w2 .awards>.f48{display:flex;align-items:center;justify-content:center;width:100%;min-height:237.5px;min-width:0;font-size:28px;white-space:nowrap}',
    '.w2 .pc-feature-rail .pc-download small{font-size:max(12px,3.57cqw)}',
    '.w2 .pc-hero .pc-slide img{object-fit:cover;object-position:center}',
    '.w2 #stage>.board.home-board[data-screen]{padding-bottom:calc(32px + var(--dock-space))}',
  ], 'home.css 只许有这几条规则(两处字号下限 + 获奖卡游戏名 + 获奖空态 + 宽屏横幅等比缩放 / 页底让出底栏(T09b #6 #8))');
  assert.match(readFileSync('src/app/v2/page.tsx', 'utf8'), /^import '@\/components\/v2\/pages\/home\/home\.css';$/m, 'home.css 没被首页引入');
  // 三处元素的结构还在(规则对得上元素)
  const html = mobile({ member: MEMBER, unread: 2 });
  assert.ok(!html.includes('class="f13"'), '顶栏口号(设计稿那家的品牌)又渲染了');
  assert.match(html, /<div class="f136 unread-badge">[\s\S]*?<p class="f138"[^>]*>2<\/p>/);
  const wide = renderToStaticMarkup(createElement(HomeWide, { banners: [], awards: { kind: 'loading' } }));
  // 勘误(X9 #7 · D-706):原写 `<div class="pc-feature-rail">`(右栏开标签不许带任何属性)。它要钉的是「`.pc-feature-rail … .pc-download small`
  // 这条字号规则对得上元素」—— 与右栏标签上有没有属性无关;没有横幅时右栏带一段收拢用的行内样式(两张卡改同一行),规则照样命中,
  // 原写法在这里红是红错了。只放开右栏开标签的属性,结构要求(右栏里的下载卡、标题、小字)不变。
  assert.match(wide, /<div class="pc-feature-rail"[^>]*>[\s\S]*?<button type="button" class="pc-download"[^>]*><strong>APP下载<\/strong><small>/);
});

// ── 公告条(T09a,走查第 10 条:原来写死「欢迎光临W国际……」)──────────────────────

const NOTICE = { id: 'ann-t09a', title: '春节充值活动', body: '活动期间首充加赠 10%' };

test('公告条:已登录且有公告 → 画本租户这一条(标题 + 正文);没有公告 → 整条不渲染;访客恒不渲染', () => {
  const on = mobile({ member: MEMBER, notice: NOTICE });
  assert.match(on, /<div class="f27" data-action="info\/公告" role="button" tabindex="0" aria-label="公告:春节充值活动">[\s\S]*?<p class="f31"[^>]*><b>春节充值活动<\/b> 活动期间首充加赠 10%<\/p>/);
  assert.ok(!mobile({ member: MEMBER, notice: null }).includes('class="f27"'), '没有公告还画了公告条');
  assert.ok(!mobile({ member: null, notice: null }).includes('class="f27"'), '访客画了公告条');
  assert.ok(!renderHomePage(null).includes('class="f27"'), '首页(访客)画了公告条');
});

test('公告取数:谁看得到 —— 未登录 / 别的租户的会话 / 域名对不上任何租户 一律 null,且没去查;本租户已登录才查到', async () => {
  const { loadHomeNotice } = await import('../src/lib/homePage');
  const tenant = { id: 'tenant-a' } as Parameters<typeof loadHomeNotice>[0]['tenant'];
  // 桩**一定有公告**:门一旦漏开,下面三条就拿到它而变红(勘误:原版本用真库、tenant-a 下本来就没有公告,
  // 门拆了也是 null —— 分不出「被挡住」与「查了没有」,指挥官证伪拆掉租户比对后它照绿)。
  const calls: Array<[string, number]> = [];
  const read = async (tenantId: string, limit: number) => { calls.push([tenantId, limit]); return [{ id: 'ann-1', title: '本站公告', body: '正文' }]; };
  assert.equal(await loadHomeNotice({ tenant, user: null }, read), null, '访客拿到了公告');
  assert.equal(await loadHomeNotice({ tenant, user: { id: 'u1', tenantId: 'tenant-b' } }, read), null, '别的租户的会话拿到了本站公告');
  assert.equal(await loadHomeNotice({ tenant: null, user: { id: 'u1', tenantId: 'tenant-a' } }, read), null, '没有租户时拿到了公告');
  assert.deepEqual(calls, [], '被挡住的三种情形里仍去查了公告');
  // 正对照:本租户已登录 → 拿到桩里那一条,按本租户查、只查 1 条、只查一次
  assert.deepEqual(await loadHomeNotice({ tenant, user: { id: 'u1', tenantId: 'tenant-a' } }, read), { id: 'ann-1', title: '本站公告', body: '正文' }, '本租户已登录玩家没拿到公告');
  assert.deepEqual(calls, [['tenant-a', 1]], '正对照没有按本租户查一次');
});

test('公告同一口径:/v2 的 loadHomeNotice 与旧首页 loadHomePage 的「公告」块同一个来源、同一个可见范围、同一个 block 名', () => {
  const home = code(readFileSync('src/lib/homePage.ts', 'utf8'));
  // 旧首页那一块(本单不改它的函数体):已登录才取,listPublishedAnnouncements 第一条
  assert.match(home, /user \? block\('公告', async \(\) => \(await listPublishedAnnouncements\(tenant\.id\)\)\[0\] \?\? null, null\)/, '旧首页「公告」块的取法变了 —— 两处要一起改');
  const fn = home.slice(home.indexOf('export async function loadHomeNotice'));
  assert.ok(fn.length > 0 && fn.includes('loadHomeNotice'), 'loadHomeNotice 不在 homePage.ts');
  assert.match(fn, /if \(!tenant \|\| !user \|\| user\.tenantId !== tenant\.id\) return null;/, '/v2 公告没按「已登录 + 本域名租户」把门');
  assert.match(fn, /read: \(tenantId: string, limit: number\) => Promise<HomeNotice\[\]> = listPublishedAnnouncements,/, '/v2 公告默认读的不是 listPublishedAnnouncements');
  assert.match(fn, /return block\('公告', async \(\) => \{\s*const n = \(await read\(tenant\.id, 1\)\)\[0\];/, '/v2 公告没包 block() / 没走注入的那一步');
  assert.ok(!/loadHomeNotice\(\{[^}]*\}\s*,/.test(code(readFileSync('src/components/v2/pages/home/homeNotice.ts', 'utf8'))), '调用方传了读函数(只许单测注入)');
  const page = code(readFileSync('src/app/v2/page.tsx', 'utf8'));
  assert.match(page, /const notice = await loadV2HomeNotice\(\);\s+return <HomePage banners=\{slides\} notice=\{notice\} \/>;/, '首页没把公告传下去');
  const helper = code(readFileSync('src/components/v2/pages/home/homeNotice.ts', 'utf8'));
  assert.match(helper, /const \[user, tenant\] = await Promise\.all\(\[getCurrentUser\(\), resolveTenant\(\)\]\);\s+return loadHomeNotice\(\{ tenant, user \}\);/, '会话 / 租户不是只信服务端');
  for (const f of repoFiles(/^src\/components\/v2\/.*\.tsx?$/)) {
    if (/^'use client'/.test(readFileSync(f, 'utf8'))) assert.ok(!/homeNotice'/.test(readFileSync(f, 'utf8')), `${f} 是客户端组件却引了 homeNotice`);
  }
});
