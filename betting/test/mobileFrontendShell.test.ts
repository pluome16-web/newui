import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LaunchFailureView } from '../src/components/games/LaunchFailureView';
import { LAUNCH_FAILURE_PLAYER_COPY, LAUNCH_FAILURE_REASONS } from '../src/lib/launchFailureSpec';
import { isBettingPath, isNfggMobileGamePath } from '../src/components/aurora/gameRoutes';
import { repoFiles } from './scanFiles';

/**
 * NFGG 手机外壳守卫(2026-09-22)。
 *
 * ── 为什么有这个文件 ───────────────────────────────────────────────────────
 * `.claude/rules/frontend-aurora.md` 从 2026-09-21 起就写着「手机外壳由
 * `test/mobileFrontendShell.test.ts` 守」,而**这个文件当时根本不存在** ——
 * 一条指着不存在守卫的「已守」,比写「没守」更糟:它让人不再去看这一面。
 * 于是 2026-09-21 那一批把三方启动页的手机样式与组件开关都写好了、**一处都没接上**,
 * 十几天没有任何东西喊过(typecheck 不看 class 字符串,单测不渲染,E2E 断的是发没发钱)。
 *
 * ── 这里钉的两条是**形态**,不是那几个具体类名 ─────────────────────────────
 * ①「引用了一个谁也没定义过的 CSS 变量」——`var(--x)` 不带兜底时,整条声明是无效 calc,
 *    被浏览器**整条丢掉**,零报错。本批的根因正是它(`--nfgg-mobile-nav-h`)。
 * ②「写了样式但没有任何元素挂它」—— 半途而废的改造长的就是这个样子。
 * 两条都不针对某一页,新加的页自动进扫描面。
 */

(globalThis as { React?: typeof React }).React = React;

const read = (f: string) => readFileSync(f, 'utf8');
const CSS = 'src/app/globals.css';
const LAUNCH_PAGE = 'src/app/games/launch/[code]/page.tsx';
const TABBAR = 'src/components/aurora/MobileTabBarClient.tsx';
const PLAYER_MAIN = 'src/components/aurora/PlayerMain.tsx';
/**
 * 去注释:注释里正解释着这些名字,不能让它喂饱守卫(纪律 ②ʸ)。
 * **先去行注释,再去块注释** —— 反过来的话,一句行注释里出现字面的「斜杠星号」
 * (本仓库真有:`MobileTabBarClient` 在讲 `/games/provider/*` 那条旧判据)就成了块注释的开头,
 * 一路吞到文件后面任意一个收尾符为止,把中间的真代码全吃掉。表现是守卫红在一句无关的话上。
 * 行注释的判据要避开 `://` 与引号里的双斜杠。
 */
const stripComments = (s: string) => s
  .replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1')
  .replace(/\/\*[\s\S]*?\*\//g, '');

// ── A · 引用了但没人定义的 CSS 变量 ────────────────────────────────────────

test('A① globals.css 里不带兜底的 var(--x),每一个都必须真的被定义过', () => {
  const css = stripComments(read(CSS));
  const defined = new Set([...css.matchAll(/(--[A-Za-z0-9_-]+)\s*:/g)].map((m) => m[1]));
  // 还有一类是**在 TSX 里内联设进 style 的**(如游戏卡封面的 `--tile-grad`)——
  // 它们在 CSS 里查不到定义,但确实有人设,所以扫一遍源码补进来。
  // 写法是 `style={{ ['--tile-grad' as string]: … }}`(TS 不认自定义属性,得断言一下),
  // 所以引号后面可能跟着 `as string]`。只认引号里那个名字,别把写法钉死。
  for (const f of repoFiles(/^src\/.*\.tsx?$/)) {
    for (const m of read(f).matchAll(/'(--[A-Za-z0-9_-]+)'(?:\s+as\s+string)?\s*\]?\s*:/g)) defined.add(m[1]);
  }
  assert.ok(defined.size > 80, `只解析出 ${defined.size} 个变量定义 —— 扫描面塌了,防空转`);

  // 只判**不带兜底**的那一半:`var(--x, 12px)` 少了定义也仍然是有效声明,那是有意的写法。
  const bare = [...css.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)\s*\)/g)].map((m) => m[1]);
  assert.ok(bare.length > 50, `只扫到 ${bare.length} 处无兜底引用 —— 扫描面塌了`);
  const missing = [...new Set(bare)].filter((v) => !defined.has(v));
  assert.deepEqual(missing, [],
    `这些 CSS 变量被引用但从未定义 —— 整条声明会被浏览器丢掉且零报错:${missing.join(', ')}`);
});

test('A② 底栏净空只许有一份几何:三处消费方都读 --au-tabbar-h,设计稿那套变量名不许回来', () => {
  const css = stripComments(read(CSS));
  // 设计稿自带的 `--nfgg-mobile-nav-*` 从未定义过,当年整段搬过来时漏了换。别让它回来。
  assert.doesNotMatch(css, /var\(\s*--nfgg-mobile-nav-/,
    'CSS 里又出现了 --nfgg-mobile-nav-*(设计稿那套,本仓库从未定义)');
  // 三处**逐条**钉:合成「至少有一处读了」的话,删掉其中一处照样绿,而那一页的玩家会被底栏盖住。
  //
  // ⚠️ **钉的是算式不是变量名**。第一版只断言「`var(--au-tabbar-h)` 出现过」,
  // 于是我自己把定高那两条写成了 `- var(--au-tabbar-b) + var(--au-tabbar-h)`(该减的加上了,
  // 页面反而高出一个底栏),而守卫全绿 —— 纪律 ②ˣ 的标本:grep 证明某个符号出现过,
  // 永远证明不了它此刻算出来的是什么。所以定高的两条要求**两项都是减**,
  // 滚动的那条要求它是**加进内边距**。
  for (const [cls, why] of [
    ['.nfgg-provider-game{', '三方启动页容器'],
    ['.nfgg-provider-failure-page{', '三方启动失败页'],
  ] as const) {
    const at = css.indexOf(cls);
    assert.ok(at > 0, `${why}(${cls})不在 CSS 里了`);
    const decl = css.slice(at, css.indexOf('}', at));
    assert.match(decl, /height:\s*calc\(100dvh[^;]*- var\(--au-tabbar-b\) - var\(--au-tabbar-h\)\)/,
      `${why}的高度没有把底栏**减掉**(写成加号的话页面会高出一整个底栏,而变量名照样在)`);
    assert.match(decl, /- var\(--au-head-h\)/, `${why}的高度没减顶栏 —— 手机上顶栏是占位的`);
  }
  const inhouseAt = css.indexOf('.nfgg-inhouse-player-main{');
  assert.ok(inhouseAt > 0, '自研对局页的 main 那条不在 CSS 里了');
  assert.match(css.slice(inhouseAt, css.indexOf('}', inhouseAt)),
    /padding-bottom:\s*calc\(var\(--au-tabbar-b\) \+ var\(--au-tabbar-h\)/,
    '自研对局页是滚动页,底栏净空要**加进内边距**(减掉是另一回事)');
});

// ── B · 写了样式却没有任何元素挂它 ─────────────────────────────────────────

test('B① 游戏页那几组 NFGG 类,每一个都必须真的被某个组件挂上', () => {
  const css = stripComments(read(CSS));
  const classes = [...new Set([...css.matchAll(/\.(nfgg-(?:provider|inhouse)-[a-z0-9-]+)/g)].map((m) => m[1]))];
  assert.ok(classes.length >= 12, `只扫到 ${classes.length} 个类 —— 扫描面塌了,防空转`);
  // 源码里按**完整类名边界**找,不用 includes:`.nfgg-provider-game` 是
  // `.nfgg-provider-game-head` 的前缀,用 includes 的话前者永远"有人用"(本批的实撞)。
  const srcs = repoFiles(/^src\/.*\.tsx$/).map((f) => read(f)).join('\n');
  const dead = classes.filter((c) => !new RegExp(`(^|[\\s"'\`])${c}([\\s"'\`]|$)`, 'm').test(srcs));
  assert.deepEqual(dead, [],
    `这些样式没有任何元素挂它 —— 改造做了一半的形态:${dead.join(', ')}`);
});

// ── C · 三方启动页:手机那一档的三个开关逐条钉 ──────────────────────────────

test('C① 启动页把手机那一档的开关都传了(三条各钉一条,不合并)', () => {
  const src = stripComments(read(LAUNCH_PAGE));
  assert.match(src, /variant="provider"/, '启动页没传 variant="provider" —— 手机上会渲染成桌面那颗玻璃胶囊');
  assert.match(src, /mobileSub=\{sub\}/, '启动页没传 mobileSub —— 手机上副标题与试玩标识挤在标题那一行');
  assert.match(src, /className="nfgg-provider-game /, '启动页容器没挂 nfgg-provider-game —— 手机上高度不减顶栏与底栏,画面被顶出屏幕');
});

// ── D · 启动失败页 ─────────────────────────────────────────────────────────

const render = (r: (typeof LAUNCH_FAILURE_REASONS)[number], support: boolean) =>
  renderToStaticMarkup(createElement(LaunchFailureView, { reason: r, supportEnabled: support }));

test('D① 失败页挂了手机外壳,且软 / 硬两档各自出现过(两个方向各钉一条)', () => {
  const tones = new Set<string>();
  for (const reason of LAUNCH_FAILURE_REASONS) {
    const html = render(reason, true);
    assert.match(html, /class="nfgg-provider-failure-page"/, `${reason}:失败页没有手机外壳`);
    const tone = /data-tone="(soft|hard)"/.exec(html)?.[1];
    assert.ok(tone, `${reason}:失败页没有软 / 硬档标记`);
    // 判据必须跟着 suggestSupport 走,不许另立一张按类别名硬编码的表 ——
    // 那种形态是「文案说换一款、图标却是红色警示」,而两处代码单看都对。
    assert.equal(tone, LAUNCH_FAILURE_PLAYER_COPY[reason].suggestSupport ? 'hard' : 'soft',
      `${reason}:软 / 硬档与 suggestSupport 对不上`);
    tones.add(tone);
  }
  assert.deepEqual([...tones].sort(), ['hard', 'soft'],
    '九个类别只渲染出一档 —— 那道判定等于没有(拆掉它也不会红)');
});

test('D② 失败页的页头:有游戏名就画名字与分类,没有也要有返回键;全页仍只有一个 h1', () => {
  // 设计稿 `gheadFailHtml` 画着返回键 + 游戏名 + 分类。名字**可能拿不到**
  //(「本站未上架」那一支目录里查无此码),那时只剩返回键 —— 两种都要成立。
  const withName = renderToStaticMarkup(createElement(LaunchFailureView,
    { reason: 'network' as const, supportEnabled: true, name: '3 Buzzing Wilds', sub: '电子' }));
  assert.match(withName, /class="nfgg-provider-failure-head lg:hidden"/, '失败页没有手机页头');
  assert.ok(withName.includes('3 Buzzing Wilds') && withName.includes('电子'), '页头没画游戏名与分类');
  const bare = render('unavailable', true);
  assert.match(bare, /class="nfgg-provider-failure-head lg:hidden"/, '拿不到游戏名时连返回键都没有了 —— 手机玩家在这一页退不回去');
  assert.match(bare, /aria-label="返回游戏厅"/, '页头里没有返回游戏厅的入口');
  // 页头**不许**再带一个 h1:这一页的主语是「没能打开这款游戏」,全页只许有一个。
  for (const html of [withName, bare]) {
    assert.equal((html.match(/<h1\b/g) ?? []).length, 1, '失败页的 h1 不是恰好一个(页头里混进了第二个?)');
  }
});

// ── E · 底部 Tab:哪几页渲染 ────────────────────────────────────────────────

test('E① 底部 Tab:NFGG 两类游戏页渲染、六合彩仍不渲染 —— 两个方向各钉一条', () => {
  const tab = stripComments(read(TABBAR));
  // 判定必须与顶栏那一半共用同一个函数:各判一次的形态正是本批修的那个
  //(顶栏回来了、底栏没回来,玩家看到两代设计拼在一起)。
  assert.match(tab, /isNfggMobileGamePath\(pathname\)/, '底部 Tab 没用与顶栏同一个单源判定');
  assert.match(tab, /if \(isBetting && !isNfggMobileGamePath\(pathname\)\) return null;/,
    '底部 Tab 的显隐判定被改写了 —— 改之前先确认两类游戏页仍然渲染、六合彩仍然不渲染');
  // 行为断言(源码里那句话指的是什么,grep 证明不了 —— 纪律 ②ˣ)
  assert.equal(isNfggMobileGamePath('/games/dice'), true, '自研对局页该渲染底部 Tab');
  assert.equal(isNfggMobileGamePath('/games/launch/pp%3Agates'), true, '三方启动页该渲染底部 Tab');
  assert.equal(isNfggMobileGamePath('/lottery/mark6'), false, '六合彩投注页不该渲染底部 Tab');
  assert.equal(isBettingPath('/games/dice') && !isNfggMobileGamePath('/games/dice'), false);
});

test('E② 底栏净空:自研页走类名、三方启动页不许再加一层内边距', () => {
  const main = stripComments(read(PLAYER_MAIN));
  assert.match(main, /isInhouseGamePath\(pathname \?\? ''\)/, 'PlayerMain 没按单源判定自研对局页');
  assert.match(main, /nfgg-inhouse-player-main/, '自研对局页的 main 没挂底栏净空类 —— 最底下那一截会被 Tab 栏盖住');
  // 三方启动页是**定高**页,自己按同一组变量减掉了底栏;main 再加 96px 会把画面顶出去。
  assert.doesNotMatch(main, /nfgg-provider-player-main/,
    '三方启动页又在 main 上加了一层 —— 那一页是定高的,会被顶出 96px');
});

test('E③ 手机全局 chrome 在两类游戏页上是**三样一起**回来的:顶栏 / 底部 Tab / 客服球', () => {
  // 三处各判一次的形态是「顶栏和 Tab 回来了、球没回来」—— 2026-09-22 实机比稿当场抓到的正是它
  // (设计稿那两份的 `.sup-fab` 都画着球,而我们这一页不渲染)。所以三处**逐个**钉,不合并。
  for (const [f, why] of [
    ['src/components/aurora/StickyChrome.tsx', '品牌顶栏'],
    ['src/components/aurora/MobileTabBarClient.tsx', '底部 Tab'],
    ['src/components/aurora/MobileSupportFab.tsx', '客服悬浮球'],
  ] as const) {
    assert.match(stripComments(read(f)), /isNfggMobileGamePath\(pathname\)/,
      `${why}没走与另外两处同一个判定 —— 手机上这两页会缺这一样`);
  }
  const fab = stripComments(read('src/components/aurora/MobileSupportFab.tsx'));
  // 勘误(2026-09-23):六合彩也渲染客服球了(设计稿那一页画着它),所以这条不再带 `/lottery/`。
  assert.match(fab, /if \(isBettingPath\(pathname\) && !isNfggMobileGamePath\(pathname\)\) return null;/,
    '客服球的显隐判定被改写了 —— 改之前先确认两类游戏页与六合彩都渲染');
});

test('E④ 底部「游戏」在 /games 底下每一页都高亮(设计稿四份稿子里这一项都是 true)', () => {
  const tab = stripComments(read(TABBAR));
  assert.match(tab, /href="\/games"[^>]*data-active=\{pathname\.startsWith\('\/games'\)\}/,
    '「游戏」那一项又变回精确匹配 —— 玩家进了分类厅 / 对局页 / 启动页,底栏一项都不亮');
});

test('A③ 手机专用样式不许有「丢了媒体查询包裹」的裸副本 —— 那会静默改掉桌面', () => {
  // 实撞(2026-09-22):`globals.css` 末尾有三行,是 <1024px 块里那三行的**逐字副本**,
  // 却裸在任何媒体查询之外。2026-09-21 那一批整段粘贴时第二份丢了 `@media` 包裹。
  // 当时没人挂 `.nfgg-provider-game-head`,所以它是死样式、看不出来;这一批把类接上,
  // **桌面的游戏头当场被抹掉了玻璃胶囊** —— 而手机端怎么看都对,单测也全绿。
  // 同一份里 `.nfgg-inhouse-stage` 有人用,所以自研对局页的桌面版已经被它改着了。
  //
  // 判据只认**整行逐字副本**这一种形态:一份在 max-width 块里、一份裸着。
  // 不判「同一个类名两边都出现」—— 那是合法写法(桌面基线 + 手机覆盖),会误报。
  const lines = read(CSS).split('\n');
  const depth: string[] = [];
  const scopeOf: ('mobile' | 'bare')[] = [];
  for (const line of lines) {
    // 行首先结算这一行所处的上下文,再按本行的括号更新(规则与 `{` 常在同一行)
    scopeOf.push(depth.some((d) => d.includes('max-width')) ? 'mobile' : 'bare');
    for (const m of line.matchAll(/@media([^{]*)\{|\{|\}/g)) {
      if (m[0] === '}') depth.pop();
      else depth.push(m[1] ?? '');
    }
  }
  const mobile = new Map<string, number>();
  lines.forEach((l, i) => { if (scopeOf[i] === 'mobile' && l.includes('.nfgg-')) mobile.set(l, i + 1); });
  assert.ok(mobile.size > 30, `只解析出 ${mobile.size} 行手机样式 —— 扫描面塌了,防空转`);
  const strays = lines
    .map((l, i) => ({ l, n: i + 1 }))
    .filter(({ l, n }) => scopeOf[n - 1] === 'bare' && mobile.has(l))
    .map(({ l, n }) => `第 ${n} 行(与第 ${mobile.get(l)} 行逐字相同,但没包在 max-width 里):${l.trim().slice(0, 60)}…`);
  assert.deepEqual(strays, [], `这些手机样式有一份裸副本,会静默改掉桌面:\n${strays.join('\n')}`);
});
