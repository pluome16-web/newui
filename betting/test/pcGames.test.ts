import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { regionFrom } from './sliceAt';
import { LaunchFailureView } from '../src/components/games/LaunchFailureView';

// 电脑端(≥1024px)游戏厅 / 三方启动页 / 自研游戏页 按 NFGG PC 原型改版的守卫
// (PRD docs/prd/2026-09-23-pc-nfgg-desktop.md §3.2 第 2–4 条;原型 `NFGG-PC-游戏厅.html` / `NFGG-PC-游戏启动页.html` / `NFGG-PC-自研游戏.html`)。
//
// 钉三类东西,每类都是 typecheck / 单测全绿也看不出来的形态:
//  A · **电脑端的新结构只在电脑端出现**(`hidden lg:*`)—— 漏写 `hidden` 的话手机会多出一整块;
//  B · **原型里有、系统没有的控件走「正在接入」**(排序 / 收藏 / 自动投注)—— 做成真控件就是假配置面;
//  C · **断点折叠照原型**:网格 5 → 4 列(<1180)、侧板 300 → 52 竖条(<1280)。
// 按落点逐条钉(纪律 ②⁷),不合并成「至少有一处」。

(globalThis as { React?: typeof React }).React = React;

const read = (f: string) => readFileSync(f, 'utf8');
/** 去注释:先按行剥 `//`,再剥块注释(与 gameHall 守卫同一个顺序,原因见那里的 codeOf)。 */
const code = (f: string) => read(f).split('\n').filter((l) => !l.trim().startsWith('//')).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');

const BROWSER = 'src/components/games/HallBrowser.tsx';
const GRID = 'src/components/games/PagedGameGrid.tsx';
const TILE = 'src/components/lobby/GameTile.tsx';
const HEADER = 'src/components/games/GameHeader.tsx';
const WALLET = 'src/components/games/GameWallet.tsx';
const FRAME = 'src/components/games/GameFrame.tsx';
const LAUNCH = 'src/app/games/launch/[code]/page.tsx';
const PLAY = 'src/app/games/[game]/GamePlay.tsx';
const HALL_CSS = 'src/styles/pc/hall.css';
const GAME_CSS = 'src/styles/pc/game.css';

/** 找到带某个 `pc-` 类的那一处 className,断言它在手机上是隐藏的(`hidden` + 某个 `lg:` 显示档)。 */
function assertDesktopOnly(file: string, cls: string) {
  const src = code(file);
  // 类名按完整边界匹配(`pc-side` 是 `pc-side-pane` 的前缀,`\\b` 会把两者混在一起)
  const re = new RegExp(`className=(?:"|\\{\`)([^"\`]*(?<![\\w-])${cls}(?![\\w-])[^"\`]*)(?:"|\`\\})`, 'g');
  const hits = [...src.matchAll(re)].map((m) => m[1]);
  assert.ok(hits.length >= 1, `${file}:找不到 .${cls} —— 守卫失去目标`);
  for (const h of hits) {
    assert.match(h, /(?<![\w:-])hidden(?![\w-])/, `${file} 的 .${cls} 没有 \`hidden\` —— 手机上会多出一块电脑端结构(${h})`);
    assert.match(h, /\blg:(block|flex|grid|inline|inline-flex)\b/, `${file} 的 .${cls} 在电脑端没有显示档(${h})`);
  }
}

test('A① 电脑端新结构一律 `hidden lg:*`(按落点逐个钉)', () => {
  assertDesktopOnly(GRID, 'pc-ggrid');
  assertDesktopOnly(GRID, 'pc-hmore');
  assertDesktopOnly(GRID, 'pc-empty');
  assertDesktopOnly(HEADER, 'pc-back');
  assertDesktopOnly(HEADER, 'pc-gm');
  assertDesktopOnly(HEADER, 'pc-vendor');
  assertDesktopOnly(HEADER, 'pc-clock');
  assertDesktopOnly(WALLET, 'pc-gwallet');
  assertDesktopOnly(FRAME, 'pc-mask');
  assertDesktopOnly(PLAY, 'pc-side');
  assertDesktopOnly(PLAY, 'pc-auto');
  assertDesktopOnly(PLAY, 'pc-fair');
  // PcHallTop 的根:整块电脑端
  const top = regionFrom(code(BROWSER), 'function PcHallTop(', 'function vendorMark(', 'PcHallTop');
  assert.match(top, /return \(\s*<div className="hidden lg:block">/, 'PcHallTop 的根不是 `hidden lg:block` —— 手机会多出面包屑 / 厅头 / 工具行');
});

test('A② 游戏厅:搜索态与浏览态都渲染电脑端上半截,手机标题行在电脑端让位(每屏只一个 h1)', () => {
  const src = code(BROWSER);
  assert.equal((src.match(/<PcHallTop\b/g) ?? []).length, 2, '电脑端厅头 / 工具行不是搜索态与浏览态各一处');
  const headings = [...src.matchAll(/className="(nfgg-hall-heading[^"]*)"/g)].map((m) => m[1]);
  assert.equal(headings.length, 2, '手机标题行不是两处(搜索态 + 浏览态)');
  for (const h of headings) assert.match(h, /\blg:hidden\b/, `手机标题行在电脑端没有让位 —— 电脑端会出现两个 h1(${h})`);
});

test('A③ 游戏厅网格:手机那份 `lg:hidden`、电脑那份用 PcGameCard 且透传 loggedIn', { todo: 'PO 2026-09-24 定先不拦:远端同事电脑端样式改动所致,照跑照报、不判红(ADR-54)' }, () => {
  const src = code(GRID);
  assert.match(src, /const mobOnly = pc \? ' lg:hidden' : ''/, '手机网格在电脑端的让位开关没了');
  assert.match(src, /grid grid-cols-3[^`]*\$\{mobOnly\}`/, '手机三列网格没挂 mobOnly —— 电脑端会两套网格叠在一起');
  assert.match(src, /<PcGameCard key=\{g\.code\} g=\{g\} loggedIn=\{loggedIn\} \/>/, '电脑端卡片没透传 loggedIn —— 未登录点卡片会直接跳走而不是弹登录框');
  assert.match(src, /已显示 \$\{st\.items\.length/, '电脑端「已显示 n / total」进度没了(原型 `.more`)');
});

test('B① 原型里系统没有的控件:排序 / 收藏 / 自动投注 → 正在接入(不做假控件)', () => {
  const top = regionFrom(code(BROWSER), 'function PcHallTop(', 'function vendorMark(', 'PcHallTop');
  const sort = regionFrom(top, '<div className="pc-hsort">', '</div>', '排序按钮');
  assert.match(sort, /openComingSoon\(/, '排序下拉没走「正在接入」');
  assert.doesNotMatch(top, /<select\b/, '排序做成了真下拉 —— 系统没有排序参数,那是假控件');
  const card = regionFrom(code(TILE), 'export function PcGameCard(', null, 'PcGameCard');
  const fav = regionFrom(card, 'className="pc-fav"', '</span>', '收藏心');
  assert.match(fav, /openComingSoon\('收藏游戏'\)/, '收藏心没走「正在接入」');
  assert.doesNotMatch(card, /<button\b/, '卡片里嵌了 <button> —— 外层可能已是按钮,按钮套按钮会被浏览器拆开(水合失败)');
  const auto = regionFrom(code(PLAY), "{pcTab === 'auto' && (", "\n      )}", '自动页签');
  assert.match(auto, /openComingSoon\(/, '「自动」页签的按钮没走「正在接入」');
  assert.doesNotMatch(auto, /fetch\(|play\(\)|value=\{/, '「自动」页签接了真下注 / 预填了数字');
});

test('B② 卡片:维护遮罩复用同一份文案,原型的 HOT / NEW / 热度字没有数据就不画', { todo: 'PO 2026-09-24 定先不拦:远端同事 6c2fc856 改动所致,照跑照报、不判红(ADR-54)' }, () => {
  const card = regionFrom(code(TILE), 'export function PcGameCard(', null, 'PcGameCard');
  assert.match(card, /<span className="pc-maint">\{g\.maskLabel\}<\/span>/, '电脑端卡片没画维护遮罩');
  assert.doesNotMatch(card, /HOT|NEW|火爆|热门/, '电脑端卡片画了没有数据来源的角标 / 热度字');
});

test('A④ 三方启动页:电脑端游戏头 + 16:9 舞台 + 加载遮罩;失败遮罩只有一个 h1、只写类别', () => {
  const page = code(LAUNCH);
  assert.match(page, /className="nfgg-provider-game [^"]*\bpc-gpage\b/, '启动页根节点没挂电脑端整页沉浸');
  assert.match(page, /id="game-stage" className="[^"]*\bpc-gstage\b/, '舞台没挂电脑端 16:9 样式');
  assert.match(code(FRAME), /onLoad=\{\(\) => setLoaded\(true\)\}/, '加载遮罩没接 iframe 的 onLoad —— 会一直盖着');
  const css = read(GAME_CSS);
  assert.match(css, /#game-stage\.pc-gstage > iframe \{[^}]*aspect-ratio: 16 \/ 9/, '电脑端舞台不是 16:9');
  const html = renderToStaticMarkup(createElement(LaunchFailureView, { reason: 'provider_rejected', supportEnabled: true, name: '测试游戏', sub: '电子', vendor: '某厂商' }));
  assert.equal((html.match(/<h1\b/g) ?? []).length, 1, '失败页出现了第二个 h1');
  assert.match(html, /<em class="pc-vendor">某厂商<\/em>/, '失败页电脑端游戏头没有厂商名');
  assert.match(html, /class="pc-btn pc-btn-pri pc-btn-sm hidden lg:inline-flex"[^>]*>重试/, '失败遮罩没有重试');
  const unavailable = renderToStaticMarkup(createElement(LaunchFailureView, { reason: 'unavailable', supportEnabled: true, name: '测试游戏' }));
  assert.doesNotMatch(unavailable, />重试</, '「本站未上架」也给了重试 —— 重试多少次都一样');
  // 手机页头仍不写厂商(09-14 对手机仍有效)
  const mobileHead = /<div class="nfgg-provider-failure-head lg:hidden">[\s\S]*?<\/div>/.exec(html)?.[0] ?? '';
  assert.ok(mobileHead.length > 0, '找不到失败页手机页头 —— 下面的反向断言会空转');
  assert.doesNotMatch(mobileHead, /某厂商/, '手机失败页头写了厂商名');
});

test('A⑤ 游戏头时钟:首渲染是确定值(水合安全),真实时间在 effect 里补,按租户时区', () => {
  const clock = regionFrom(code(HEADER), 'function PcSiteClock(', null, 'PcSiteClock');
  assert.match(clock, /useState<string \| null>\(null\)/, '时钟首渲染不是确定值');
  assert.match(clock, /\{now \?\? '--:--:--'\}/, '时钟首渲染不是占位');
  assert.match(clock, /useEffect\(/, '真实时间没放进 effect');
  assert.match(clock, /useSiteTime\(\)/, '时钟没按租户时区走');
});

test('A⑥ 游戏头钱包胶囊:余额 / 刷新 / 充值 / 全屏都还是原来那一套', () => {
  const w = regionFrom(code(WALLET), 'className="pc-gwallet', null, '电脑端钱包胶囊');
  assert.match(w, /\{displayedBalance\}/, '胶囊里没有余额');
  assert.match(w, /onClick=\{refresh\}/, '胶囊里没有刷新');
  assert.match(code(WALLET), /const refresh = useCallback\(\(\) => \{[\s\S]{0,80}void load\(\);/, '刷新没走同一个 load');
  assert.match(w, /openWallet\('deposit'\)/, '胶囊里的充值没走游戏内弹窗');
  assert.match(w, /onClick=\{toggleFullscreen\}/, '电脑端全屏钮没走全屏单源');
});

test('A⑦ 自研:投注 / 记录两块原有 DOM 按页签在电脑端让位,手机不受影响', () => {
  const src = code(PLAY);
  assert.match(src, /nfgg-inhouse-bet glass [^`]*pc-side-pane\$\{pcTab !== 'bet' \? ' lg:hidden' : ''\}/, '投注面板没按页签让位 —— 电脑端三个页签会叠在一起');
  assert.match(src, /nfgg-inhouse-history glass [^`]*pc-side-pane pc-log\$\{pcTab !== 'log' \? ' lg:hidden' : ''\}/, '「我的投注」没按页签让位');
  assert.match(src, /\(\[\['bet', '投注'\], \['auto', '自动'\], \['log', '记录'\]\] as const\)/, '侧板页签不是原型的 投注 / 自动 / 记录');
});

test('C① 断点折叠照原型:网格 5 列(<1180 为 4 列)· 侧板 300(<1280 折成 52 竖条)', () => {
  const hall = read(HALL_CSS);
  assert.match(hall, /\.pc-ggrid \{[^}]*grid-template-columns: repeat\(5, 1fr\)/, '游戏厅网格不是 5 列');
  const narrow = regionFrom(hall, '@media (max-width: 1180px)', '}\n}', '1180 断点');
  assert.match(narrow, /\.pc-ggrid \{ grid-template-columns: repeat\(4, 1fr\); \}/, '<1180 没折成 4 列');
  const game = read(GAME_CSS);
  assert.match(game, /\.pc-side \{[^}]*width: 300px/, '侧板不是 300 宽');
  const fold = regionFrom(game, '@media (max-width: 1279px)', null, '1280 断点');
  assert.match(fold, /\.pc-own \.pc-side \{ width: 52px; \}/, '<1280 侧板没折成 52 竖条');
  assert.match(fold, /\.pc-own:not\(\[data-pc-side="open"\]\) \.pc-side-pane \{ display: none !important; \}/, '<1280 折叠时页签内容没收起');
});

test('B③ 电脑端游戏卡优先官方封面，缺图回退上传图和渐变；手机继续读原图', { todo: 'PO 2026-09-24 定先不拦:远端同事 6c2fc856 改动所致,照跑照报、不判红(ADR-54)' }, () => {
  const tile = code(TILE);
  const card = regionFrom(tile, 'export function PcGameCard(', null, 'PcGameCard');
  const catalog = code('src/lib/games.ts');
  assert.match(catalog, /source === 'UPSTREAM' \? url : null/, '目录没有区分官方同步图和运营上传图');
  assert.match(catalog, /pcImageUrl:\s*g\.officialImageUrl \?\? imageUrlFor\(r\.imageId\) \?\? g\.uploadedImageUrl/, '电脑端封面顺序不是官方 → 租户上传 → 平台手动上传');
  assert.match(card, /g\.pcImageUrl && <img src=\{g\.pcImageUrl\}/, '电脑端卡片没有读取独立的封面地址');
  assert.match(card, /<span aria-hidden className="pc-art">\{art\.glyph\}<\/span>/, '电脑端卡片缺图时没有原型渐变占位');
  assert.match(card, /\['--pc-hue' as string\]: art\.hue/, '电脑端卡片没把散列色相交给封面渐变');
  const mobile = regionFrom(tile, 'export function GameTile(', 'const PC_HUES', 'GameTile');
  assert.match(mobile, /g\.imageUrl \? \(/, '手机游戏卡不再显示真实封面图 —— 电脑端的改动漏到了手机');
  assert.match(read(HALL_CSS), /\.pc-hgcover \.pc-art \{[^}]*var\(--pc-hue, var\(--p1\)\)/, '电脑端封面渐变没读散列色相');
});
