import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { V2SurfacesProvider, type V2Member } from '../src/components/v2/common/V2Surfaces';
import { V2BrandProvider } from '../src/components/v2/common/V2Brand';
import PcFrame from '../src/components/v2/shell/PcFrame';
import { HomeMobile } from '../src/components/v2/pages/home/HomeMobile';
import { MePage } from '../src/components/v2/pages/me/MePage';
import { OffersPage } from '../src/components/v2/pages/offers/OffersPage';
import GamesLobby from '../src/components/v2/pages/games/GamesLobby';

// T09b · /v2 外壳与页面细节十条(走查 verify/T09/walkthrough.md 的 #6 #8 #9 #13 #15 #17 #19 #21 #25 #30)。
// 每条至少一条会红的断言,报错文案以「#编号」开头。纯逻辑在 `common/shellActions.ts`,这里用**动态导入**取:
// 修前那个文件不存在时,只让用到它的那几条各自红(文案点名编号),不把整份测试文件一起炸掉。

(globalThis as { React?: typeof React }).React = React;

const read = (p: string) => readFileSync(p, 'utf8');
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/[^\n'"`]*$/gm, '');
const css = (p: string) => read(p).replace(/\/\*[\s\S]*?\*\//g, '');

type ShellActions = typeof import('../src/components/v2/common/shellActions');
async function shellActions(n: string): Promise<ShellActions> {
  try {
    return await import('../src/components/v2/common/shellActions');
  } catch (e) {
    assert.fail(`${n} 外壳公共逻辑 common/shellActions.ts 不存在或导入失败:${(e as Error).message.split('\n')[0]}`);
  }
}

const MEMBER: NonNullable<V2Member> = { username: 't9b-fixture-user', balance: '$12.00' };
const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
function inShell(child: ReactElement, member: V2Member = MEMBER): string {
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never },
    createElement(V2BrandProvider, { brand: { name: '丙站', wide: null, mark: null } },
      createElement(V2SurfacesProvider, { member, wide: null, children: child }))));
}
const meHtml = () => inShell(createElement(MePage, { name: '丙', joinNote: '加入丙站的第1天', vip: null, profit: { 今日: '0', 近3天: '0', 近7天: '0' } as never }));
const homeHtml = () => renderToStaticMarkup(createElement(HomeMobile, {
  member: MEMBER, banners: [], awards: { kind: 'loading' }, awardsPaused: false, unread: 0, notice: null,
}));
const lobbyHtml = (cat: string) => inShell(createElement(GamesLobby, {
  cat, hall: null, hallIds: {}, first: { items: [], total: 0, nextOffset: null }, chips: [], failed: false,
}));
const CARD = {
  id: 'r1', name: '丙站充值加赠', description: null, stateText: '可参与', categoryKeys: [], endText: '截止', endLabel: '截止',
  endsAtMs: null, remainingMs: null,
};
const offersHtml = () => inShell(createElement(OffersPage, { cards: [CARD], filters: [{ key: 'all', label: '全部活动' }], failed: false }));

/** 某个元素开标签里 `attr` 的值(按出现顺序)。 */
const attrsOf = (html: string, re: RegExp, attr: string): string[] =>
  [...html.matchAll(re)].map((m) => new RegExp(`${attr}="([^"]*)"`).exec(m[0])?.[1] ?? '');

// ── #6 宽屏横幅等比缩放 ──────────────────────────────────────────────────

test('#6 宽屏首页横幅图 object-fit:cover(等比缩放,不再按设计稿默认 fill 压扁)', () => {
  const home = css('src/components/v2/pages/home/home.css');
  const rule = /\.w2 \.pc-hero \.pc-slide img\{([^}]*)\}/.exec(home);
  assert.ok(rule, '#6 home.css 没有宽屏横幅图 `.w2 .pc-hero .pc-slide img` 的规则 —— 设计稿 `.pc-slide img` 没写 object-fit,默认 fill 会把 2560×600 压进 788×280');
  assert.match(rule[1], /object-fit:cover/, `#6 宽屏横幅图的 object-fit 不是 cover:${rule[1]}`);
  // 设计稿那条通用规则(只给宽高)仍是 0,2,0 / 0,2,1,本条 0,3,1 压得住;它若被人加了 object-fit,这里也要知道
  assert.doesNotMatch(css('src/components/v2/w2.css'), /\.w2 \.pc-slide img[^{]*\{[^}]*object-fit/, '#6 w2.css 的 `.pc-slide img` 自己写了 object-fit,本条的前提变了');
});

// ── #8 首页页底让出底栏 ──────────────────────────────────────────────────

test('#8 手机首页页底补底栏高(有横幅时「APP下载」的「下载」按钮不被底栏压住)', () => {
  const generic = /\.w2 #stage>\.board\[data-screen\]\{[^}]*padding-bottom:32px/;
  assert.match(css('src/components/v2/w2.css'), generic, '#8 前提变了:w2.css 那条把首页 padding-bottom 盖成 32px 的通用规则不在了');
  const home = css('src/components/v2/pages/home/home.css');
  const rule = /\.w2 #stage>\.board\.home-board\[data-screen\]\{([^}]*)\}/.exec(home);
  assert.ok(rule, '#8 home.css 没有给首页画面让出底栏的规则(选择器须比 `.w2 #stage>.board[data-screen]` 多一层,才压得住它的 padding-bottom:32px)');
  assert.match(rule[1], /padding-bottom:calc\(32px \+ var\(--dock-space\)\)/, `#8 首页页底没有补底栏高 --dock-space:${rule[1]}`);
});

// ── #9 头像一份 ──────────────────────────────────────────────────────────

test('#9 同一玩家头像:手机首页、手机「我的」、宽屏顶栏、宽屏「我的」是同一张图', () => {
  const home = /<div class="f144"[^>]*><img[^>]*src="([^"]+)"/.exec(homeHtml())?.[1];
  const me = /<div class="f290"><img[^>]*src="([^"]+)"/.exec(meHtml())?.[1];
  const pc = /<button[^>]*class="pc-account"[^>]*><span><img[^>]*src="([^"]+)"/.exec(inShell(createElement(PcFrame)))?.[1];
  assert.ok(home && me && pc, `#9 找不到头像位:首页 ${home} · 我的 ${me} · 宽屏顶栏 ${pc}`);
  assert.equal(me, home, `#9 手机「我的」头像(${me})与手机首页(${home})不是同一张`);
  assert.equal(pc, home, `#9 宽屏顶栏头像(${pc})与手机首页(${home})不是同一张`);
  const wide = code(read('src/components/v2/pages/me/MePage.tsx'));
  assert.match(wide, /<div className="profile-id"><Img src=\{V2_AVATAR_FILE\}/, '#9 宽屏「我的」头像没取外壳那一份 V2_AVATAR_FILE');
});

test('#9 头像只在 shellActions 写一处,页面里不再写死头像文件名', async () => {
  const s = await shellActions('#9');
  assert.equal(s.V2_AVATAR_SRC, `/v2/assets/${s.V2_AVATAR_FILE}`);
  for (const f of ['src/components/v2/shell/PcFrame.tsx', 'src/components/v2/pages/home/HomeMobile.tsx', 'src/components/v2/pages/me/MePage.tsx']) {
    const src = code(read(f));
    assert.ok(!src.includes(s.V2_AVATAR_FILE) && !src.includes('b3f65'), `#9 ${f} 里又写死了头像文件名`);
  }
});

// ── #13 大厅不画假状态栏 ──────────────────────────────────────────────────

test('#13 手机大厅顶上只留状态栏的空框,不画「9:41 / 信号 / 电池」图', () => {
  for (const cat of ['slots', 'sports']) {
    const html = lobbyHtml(cat);
    assert.match(html, /<div class="f3"><div class="f4"><\/div><\/div>/, `#13 ${cat} 大厅的状态栏框 .f3>.f4 不是空的`);
    for (const art of ['7482f.svg', '23f1b.svg', 'd50b7.svg']) assert.ok(!html.includes(art), `#13 ${cat} 大厅还画着假状态栏图 ${art}`);
  }
});

// ── #15 不在大厅时点「搜索游戏」 ──────────────────────────────────────────

test('#15 搜游戏兜底:没有页面接 search 时去大厅并带上自动打开参数;大厅接了就不插手', async () => {
  const s = await shellActions('#15');
  const go = s.v2ShellAction('search', false);
  assert.deepEqual(go, { kind: 'href', href: '/v2/games/slots?search=1' }, `#15 不在大厅时搜索没有去大厅自动开面板:${JSON.stringify(go)}`);
  assert.equal(s.v2ShellAction('search', true), null, '#15 大厅已注册 search 时外壳不该再跳转');
  assert.equal(s.v2WantsSearch('?search=1'), true, '#15 大厅没认出 ?search=1');
  assert.equal(s.v2WantsSearch('?play=x'), false);
  assert.equal(s.v2WantsSearch(''), false);
});

test('#15 接线:外壳分派在页面没接时走兜底跳转;大厅挂载时读参数自动开搜索面板', () => {
  const shell = code(read('src/components/v2/common/V2Surfaces.tsx'));
  assert.match(shell, /const own = matchHandler\(handlers\.current, action\);\s*const shell = v2ShellAction\(action, own !== undefined\);/, '#15 外壳没把「页面有没有接」交给 v2ShellAction');
  assert.match(shell, /if \(shell\?\.kind === 'href'\) \{ router\.push\(shell\.href\); return; \}/, '#15 外壳没执行搜索兜底跳转');
  const lobby = code(read('src/components/v2/pages/games/GamesLobby.tsx'));
  assert.match(lobby, /if \(!v2WantsSearch\(window\.location\.search\)\) return;\s*router\.replace\(window\.location\.pathname, \{ scroll: false \}\);\s*openSearch\(\);/,
    '#15 大厅挂载时没有按 ?search=1 自动打开搜索面板(或没把参数从地址栏摘掉)');
  assert.match(lobby, /useV2Action\('search', openSearch\);/, '#15 大厅里点搜索与自动打开不是同一个 openSearch');
});

// ── #17 手机点优惠卡去旧 /promotions ──────────────────────────────────────

test('#17 优惠卡(手机 / 宽屏同一动作)整页跳旧 /promotions,不软跳转', () => {
  const html = offersHtml();
  assert.match(html, /<div class="f348 offer-card" data-action="offer-detail\/r1"/, '#17 手机优惠卡没有 offer-detail 动作');
  const src = code(read('src/components/v2/pages/offers/OffersPage.tsx'));
  assert.match(src, /useV2Action\('offer-detail\/', \(\) => window\.location\.assign\(V2_OFFERS_LEGACY_HREF\)\);/,
    '#17 点优惠卡不是整页跳 /promotions(router.push 软跳转不换根布局,旧优惠页没有旧站外壳)');
});

// ── #19 新标签直接打开时「‹」回首页 ────────────────────────────────────────

test('#19 返回判定:没有站内历史(新标签直开 / 站外进来)回首页,有才退', async () => {
  const s = await shellActions('#19');
  const O = 'http://t.localhost:3000';
  const can = (depth: number, referrer: string, historyLength: number) => s.v2CanGoBack({ depth, referrer, origin: O, historyLength });
  assert.equal(can(0, '', 2), false, '#19 新标签直接打开(history.length=2、无 referrer)判成了能退 —— 会退到 about:blank');
  assert.equal(can(0, 'https://other.example/x', 3), false, '#19 从站外进来判成了能退');
  assert.equal(can(0, `${O}/promotions`, 1), false, '#19 历史只有当前一条却判成能退');
  assert.equal(can(1, '', 2), true, '#19 站内已前进一步却不让退');
  assert.equal(can(0, `${O}/promotions`, 2), true, '#19 从本站旧页整页跳进来却不让退');
});

test('#19 接线:宽屏页头「‹」按外壳 canGoBack 判,不再只看 history.length', () => {
  const title = code(read('src/components/v2/pages/offers/OffersPage.tsx'));
  assert.match(title, /const back = \(\) => \{\s*if \(canGoBack\(\)\) router\.back\(\);\s*else router\.push\(V2_HOME\);\s*\};/, '#19 页头「‹」没有「没有站内历史回首页」的判断');
  assert.ok(!/history\.length > 1\) router\.back/.test(title), '#19 页头又按 history.length 判了');
  const shell = code(read('src/components/v2/common/V2Surfaces.tsx'));
  assert.match(shell, /const canGoBack = useCallback\(\(\) => v2CanGoBack\(\{/, '#19 外壳没有用 v2CanGoBack 给出 canGoBack');
  assert.match(shell, /depth\.current = popped\.current \? Math\.max\(0, depth\.current - 1\) : depth\.current \+ 1;/, '#19 外壳没有记站内前进步数');
});

// ── #21 分享:外壳一处,侧栏与「我的」页共用 ─────────────────────────────────

test('#21 分享行为:复制 origin + "/v2",成功 / 失败各一句', async () => {
  const s = await shellActions('#21');
  const copied: string[] = [];
  const said: string[] = [];
  await s.v2Share('http://t.localhost:3000', async (t) => { copied.push(t); return true; }, (m) => said.push(m));
  await s.v2Share('http://t.localhost:3000/', async () => false, (m) => said.push(m));
  assert.deepEqual(copied, ['http://t.localhost:3000/v2'], `#21 分享复制的地址不对:${copied}`);
  assert.deepEqual(said, [s.V2_SHARE_OK, s.V2_SHARE_FAIL], `#21 分享没有成功 / 失败各提示一句:${said}`);
  assert.equal(s.v2ShareUrl('http://t.localhost:3000/'), 'http://t.localhost:3000/v2');
});

test('#21 宽屏侧栏「分享好友」发的是外壳接的 share(页面不能覆盖),不再只变选中态', async () => {
  const s = await shellActions('#21');
  const side = /<button[^>]*data-action="([^"]*)"[^>]*>(?:(?!<\/button>).)*分享好友/.exec(inShell(createElement(PcFrame)))?.[1];
  assert.ok(side !== undefined, '#21 宽屏侧栏找不到「分享好友」');
  assert.deepEqual(s.v2ShellAction(side, true), { kind: 'share' }, `#21 侧栏「分享好友」的动作「${side}」不由外壳分享接(点了只变选中态)`);
  const shell = code(read('src/components/v2/common/V2Surfaces.tsx'));
  assert.match(shell, /if \(shell\?\.kind === 'share'\) \{ void v2Share\(window\.location\.origin, copyText, notice\); return; \}\s*if \(own\)/,
    '#21 外壳没在页面私有动作之前接 share');
});

test('「我的」页「分享好友」走同一个外壳分享(页面不再自己写一份)', async () => {
  const s = await shellActions('我的·分享');
  const row = attrsOf(meHtml(), /<div class="f356" data-action="[^"]*"[^>]*>(?:(?!<\/div>).)*<\/div><\/div><p class="f359">分享好友/g, 'data-action');
  assert.equal(row.length, 1, '「我的」页找不到「分享好友」那一行');
  assert.deepEqual(s.v2ShellAction(row[0], true), { kind: 'share' }, `「我的」页「分享好友」的动作「${row[0]}」不由外壳分享接`);
  assert.doesNotMatch(code(read('src/components/v2/pages/me/MePage.tsx')), /useV2Action\('share'/, '「我的」页又自己接了 share(第二份分享)');
});

// ── #25 「我的 · 数据概览」默认今日 ───────────────────────────────────────

test('#25 手机「我的 · 数据概览」进页时「今日」选中(与宽屏一致)', () => {
  const pressed = attrsOf(meHtml(), /<div class="f337 period"[^>]*>/g, 'aria-pressed');
  assert.deepEqual(pressed, ['true', 'false', 'false'], `#25 进页时三个周期的选中态是 ${JSON.stringify(pressed)},应为「今日」选中`);
});

// ── #30 宽屏弹窗不画拖拽条 ─────────────────────────────────────────────────

test('#30 宽屏弹窗不画拖拽条,只按外壳宽屏判定(.pc-app)一处判;手机底部弹层照旧有', () => {
  assert.match(css('src/components/v2/shell/shell.css'), /\.w2 \.pc-app #panel \.sheet:before\{content:none;display:none\}/, '#30 宽屏弹窗顶上还画着手机底部弹层的拖拽条');
  assert.match(css('src/components/v2/w2.css'), /\.w2 \.sheet:before\{content:"";display:block;width:62px/, '#30 前提变了:手机底部弹层的拖拽条规则不在了');
  for (const f of ['src/components/v2/w2.css', 'src/components/v2/pages/home/home.css', 'src/components/v2/pages/me/me.css', 'src/components/v2/pages/offers/offers.css']) {
    assert.doesNotMatch(css(f), /\.sheet:before\{[^}]*(content:none|display:none)/, `#30 ${f} 另有一处在判拖拽条(口径只许外壳一处)`);
  }
});
