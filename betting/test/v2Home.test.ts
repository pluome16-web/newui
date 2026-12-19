import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { V2SurfacesProvider, type V2Member } from '../src/components/v2/common/V2Surfaces';
import { HomePage } from '../src/components/v2/pages/home/HomePage';
import { HomeMobile, type HomeMobileProps } from '../src/components/v2/pages/home/HomeMobile';
import { HomeWide } from '../src/components/v2/pages/home/HomeWide';
import {
  AWARDS_EMPTY_TEXT, AWARDS_FAILED_TEXT, formatMultiplier, toAwardCards, unreadBadgeText, unreadLabel,
  type V2AwardsState, type V2FeedItem,
} from '../src/components/v2/pages/home/awards';
import { formatUsd } from '../src/lib/money';
import { repoFiles } from './scanFiles';

// /v2 首页(P2)。渲染断言用 react-dom/server 直出(首渲染 = 服务端直出 = 水合首帧;`useEffect` 不跑,
// 所以这里看到的就是「首渲染给确定的空态」那一帧)。浏览器侧取数(近期获奖 / 未读数)的接线另用源码断言钉。

(globalThis as { React?: typeof React }).React = React;

const MEMBER: NonNullable<V2Member> = { username: 'p2-fixture-user', balance: '$1,234.50' };

/** 外壳给页面的那层:路由上下文(`V2SurfacesProvider` 要 `useRouter`)+ 会话。路由方法都不会在直出里被调到。 */
function renderHomePage(member: V2Member): string {
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  return renderToStaticMarkup(
    createElement(AppRouterContext.Provider, { value: router as never },
      createElement(V2SurfacesProvider, { member, wide: null, children: createElement(HomePage, { banners: [] }) })),
  );
}

const mobile = (p: Partial<HomeMobileProps> = {}) => renderToStaticMarkup(createElement(HomeMobile, {
  member: null, banners: [], awards: { kind: 'loading' }, awardsPaused: false, unread: 0, ...p,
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

test('占位页没了:/v2 首页不再是那行 8px 的「新版玩家前端」', () => {
  const src = readFileSync('src/app/v2/page.tsx', 'utf8');
  assert.ok(!src.includes('新版玩家前端</h1>'), '占位页还在');
  assert.match(src, /return <HomePage banners=\{slides\} \/>;/);
});

// ── 横幅 ───────────────────────────────────────────────────────────────────

test('横幅:一张都没有 → 整块不渲染(旧首页同样做法),公告条照旧', () => {
  const html = mobile();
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

test('横幅(宽屏):桌面图;没有横幅时留空框保住两栏版面', () => {
  const html = renderToStaticMarkup(createElement(HomeWide, { banners: [{ href: 'https://example.com/x', mobile: '/m', desk: '/d1' }], awards: { kind: 'loading' } }));
  assert.match(html, /<a class="pc-slide"[^>]*href="https:\/\/example.com\/x"/);
  assert.ok(html.includes('src="/d1"'));
  const empty = renderToStaticMarkup(createElement(HomeWide, { banners: [], awards: { kind: 'loading' } }));
  assert.match(empty, /<div class="pc-hero" aria-hidden="true"><\/div>/);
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

test('近期获奖暂停钮:状态反映在 aria-pressed 与读屏名称上', () => {
  assert.match(mobile({ awardsPaused: false }), /data-action="toggle-awards" aria-label="暂停近期获奖滚动" aria-pressed="false"/);
  assert.match(mobile({ awardsPaused: true }), /data-action="toggle-awards" aria-label="继续近期获奖滚动" aria-pressed="true"/);
});

test('接线:近期获奖只从现有接口 /api/feed?big=1 取,在 useEffect 里取(首渲染不取)', () => {
  const awards = readFileSync('src/components/v2/pages/home/awards.ts', 'utf8');
  assert.match(awards, /fetch\('\/api\/feed\?big=1'/);
  const page = readFileSync('src/components/v2/pages/home/HomePage.tsx', 'utf8');
  assert.match(page, /useEffect\(\(\) => \{\n\s+let alive = true;\n\s+void fetchAwards\(\)/, 'fetchAwards 不在 useEffect 里');
  assert.match(page, /useState<V2AwardsState>\(\{ kind: 'loading' \}\)/, '获奖块的首渲染初值不是确定的 loading');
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

test('字号下限:设计稿里渲染不到 12px 的三处(口号 / 未读数 / 宽屏下载卡小字)由首页样式抬到 12px', () => {
  const css = readFileSync('src/components/v2/pages/home/home.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = css.split('\n').map((l) => l.trim()).filter(Boolean);
  assert.deepEqual(rules, [
    '.w2 .home-board .f13>.f14{font-size:24px}',
    '.w2 .home-board .unread-badge .f138{font-size:24px}',
    '.w2 .awards .f46{display:flex;align-items:center;justify-content:center;padding:0 12px;background-color:#fff}',
    '.w2 .awards .f46>.f48{width:100%;min-width:0;font-size:28px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.w2 .pc-feature-rail .pc-download small{font-size:max(12px,3.57cqw)}',
  ], 'home.css 只许有这几条规则(三处字号下限 + 获奖卡游戏名)');
  assert.match(readFileSync('src/app/v2/page.tsx', 'utf8'), /^import '@\/components\/v2\/pages\/home\/home\.css';$/m, 'home.css 没被首页引入');
  // 三处元素的结构还在(规则对得上元素)
  const html = mobile({ member: MEMBER, unread: 2 });
  assert.match(html, /<div class="f13"><p class="f14">小梦想 大乐透<\/p><\/div>/);
  assert.match(html, /<div class="f136 unread-badge">[\s\S]*?<p class="f138"[^>]*>2<\/p>/);
  const wide = renderToStaticMarkup(createElement(HomeWide, { banners: [], awards: { kind: 'loading' } }));
  assert.match(wide, /<div class="pc-feature-rail">[\s\S]*?<button type="button" class="pc-download"[^>]*><strong>APP下载<\/strong><small>/);
});
