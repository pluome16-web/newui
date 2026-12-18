import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pcNavCategories, pcNavLabel } from '../src/app/games/categories';

/**
 * 电脑端外壳(PRD docs/prd/2026-09-23-pc-nfgg-desktop.md §3.1;原型 `NFGG-PC-首页.html` 的
 * nav#nav / #progress / #dock / .sup-fab / footer / #authModal / #toast)。
 *
 * 钉的是**落点与隔离**,逐条各钉一条(纪律 ②⁷:合成「至少有一处」的话删掉其中一处照样绿):
 * ① 电脑端外壳组件只在 `hidden lg:*` 容器里渲染(手机永远看不到);
 * ② 旧顶栏 / 旧页脚在电脑端被摁住,但旧顶栏**只藏不卸**(余额胶囊是「钱变了 → 整页重算」的唯一挂点);
 * ③ 24H 客服钮只在租户开通客服时挂;控制台的「演示」只在开了演示模式时出现;
 * ④ 下注沉浸页:顶栏 / 页脚不渲染,正文不再让位;
 * ⑤ 「正在接入」:手机仍是弹窗、电脑端是底部提示,两边按事件到达时的屏宽各取一半;
 * ⑥ 登录弹窗换皮只挂类名,字段与提交逻辑不变。
 */

const read = (f: string) => readFileSync(f, 'utf8');
/** 去掉注释行 —— 注释里写着被扫的名字时,全文匹配会恒真(纪律 ②′) */
const code = (s: string) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).join('\n');
const LAYOUT = code(read('src/app/layout.tsx'));
const SHELL = read('src/styles/pc/shell.css');

test('电脑顶栏按原型类别排序，FGG 对应自研，额外分类仍可进入', () => {
  const cats = [
    { id: 'cat-custom', key: null, label: '自定义', sortOrder: 99 },
    { id: 'cat-inhouse', key: 'inhouse', label: '原创', sortOrder: 70 },
    { id: 'cat-cryptoindex', key: 'cryptoindex', label: '加密指数', sortOrder: 60 },
    { id: 'cat-fishing', key: 'fishing', label: '捕鱼', sortOrder: 30 },
    { id: 'cat-boardcard', key: 'boardcard', label: '棋牌', sortOrder: 20 },
    { id: 'cat-sports', key: 'sports', label: '体育', sortOrder: 40 },
    { id: 'cat-egame', key: 'egame', label: '电子', sortOrder: 10 },
    { id: 'cat-live', key: 'live', label: '真人', sortOrder: 0 },
    { id: 'cat-lottery', key: 'lottery', label: '彩票', sortOrder: 50 },
  ];
  assert.deepEqual(pcNavCategories(cats).map((c) => c.id), [
    'cat-lottery', 'cat-live', 'cat-egame', 'cat-sports', 'cat-boardcard', 'cat-fishing', 'cat-inhouse', 'cat-custom', 'cat-cryptoindex',
  ]);
  assert.equal(pcNavLabel(cats[1]), 'FGG专题游戏');
  assert.match(code(read('src/components/aurora/pc/PcNavClient.tsx')), /pcNavCategories\(cats\)/);
  assert.match(code(read('src/components/aurora/pc/PcNavClient.tsx')), /text === 'FGG专题游戏'/);
  assert.match(SHELL, /\.pc-fgg-prefix/);
});

// ── ① 电脑端外壳只在 hidden lg:* 容器里 ────────────────────────────────────
for (const [tag, why] of [
  ['<PcNav ', '顶栏'],
  ['<PcFooter ', '页脚'],
  ['<PcDock ', '右侧控制台'],
  ['<PcSupFab ', '24H 客服钮'],
] as const) {
  test(`① ${why}(${tag.trim()})只在根布局的 hidden lg: 容器里渲染`, () => {
    const re = new RegExp(`<div className="[^"]*\\bhidden lg:block\\b[^"]*">${tag.replace(/[<>]/g, (c) => `\\${c}`)}`);
    assert.match(LAYOUT, re, `${why}没有包在 hidden lg:block 容器里 —— 手机会看到电脑端的${why}`);
  });
}

test('① 电脑端「正在接入」提示自己带 hidden lg:flex(手机不渲染这条)', () => {
  const src = code(read('src/components/aurora/pc/PcToastHost.tsx'));
  assert.match(src, /className="pc-toast hidden lg:flex"/, '电脑端提示没有 hidden lg:flex');
});

// ── ② 旧顶栏 / 旧页脚在电脑端被摁住 ────────────────────────────────────────
test('② 旧吸顶容器(StickyChrome 常规分支)带 lg:hidden', () => {
  const src = code(read('src/components/aurora/StickyChrome.tsx'));
  // 只认常规分支(外层 div 独占一行、下一行才是 .au-head-in);下注页的手机分支本来就写在同一行且带 lg:hidden,不能拿它充数
  assert.match(src, /<div className="au-head block lg:hidden">\n\s*<div className="au-head-in /, '旧顶栏在电脑端又显示了 —— 会与 PcNav 叠成两条顶栏');
});

test('② 旧顶栏在电脑端只藏不卸:根布局仍然渲染 <TopBar />(余额胶囊的整页重算挂在它身上)', () => {
  assert.match(LAYOUT, /<StickyChrome>\s*<TopBar \/>\s*<\/StickyChrome>/, 'TopBar 被从布局里拿掉了 —— 余额变动后服务端渲染的数字会停在旧值');
});

test('② 旧页脚(AppFooter)在电脑端被摁住', () => {
  const src = code(read('src/components/aurora/AppFooter.tsx'));
  assert.match(src, /lg:!hidden`\}/, '旧页脚在电脑端又显示了 —— 会与 PcFooter 叠成两条页脚');
});

test('② 电脑端顶栏的余额只收 BalanceCapsule 的广播,不自己拉 /api/wallet', () => {
  const nav = code(read('src/components/aurora/pc/PcNavClient.tsx'));
  assert.match(nav, /addEventListener\(BALANCE_EVENT/, 'PcNav 不再收余额广播 —— 电脑端顶栏余额会停在首屏值');
  assert.doesNotMatch(nav, /\/api\/wallet/, 'PcNav 自己拉余额了 —— 与 BalanceCapsule 重复取数');
  const cap = code(read('src/components/aurora/BalanceCapsule.tsx'));
  assert.match(cap, /dispatchEvent\(new CustomEvent\(BALANCE_EVENT/, 'BalanceCapsule 不再广播新余额 —— 电脑端顶栏收不到');
});

// ── ③ 客服钮 / 演示按钮跟着开关走 ───────────────────────────────────────────
test('③ 24H 客服钮挂在 supportParams 分支里(租户没开通客服就不渲染)', () => {
  const i = LAYOUT.indexOf('{supportParams && (');
  assert.ok(i >= 0, '找不到 supportParams 分支 —— 守卫会空转');
  const branch = LAYOUT.slice(i, LAYOUT.indexOf(')}', LAYOUT.indexOf('</>', i)));
  assert.match(branch, /<PcSupFab \/>/, '24H 客服钮不在 supportParams 分支里 —— 未开通客服的租户会看到一颗点了没反应的钮');
});

test('③ 客服 widget 自带的悬浮球在电脑端被摁住(同一入口一屏两处)', () => {
  assert.match(SHELL, /\.ai-support-bubble \{ display: none !important; \}/, '电脑端 widget 悬浮球与 24H 客服钮会同时出现');
});

test('③ 控制台「演示」只在开了演示模式时出现', () => {
  assert.match(LAYOUT, /<PcDock demo=\{demoSlots\.length > 0\} \/>/, 'PcDock 的演示开关不是由 demoSlots 决定的');
  const dock = code(read('src/components/aurora/pc/PcDock.tsx'));
  assert.match(dock, /\{demo && !betting && \(/, '「演示」按钮不再受 demo 开关控制');
});

test('③ 控制台「换肤」调起现有换肤面板,旧把手在电脑端让位', () => {
  const dock = code(read('src/components/aurora/pc/PcDock.tsx'));
  assert.match(dock, /openSkinPanel\(\)/, '控制台的「换肤」不再调起换肤面板 —— 电脑端换肤零入口');
  assert.match(SHELL, /button\[aria-controls="au-skin-panel"\] \{ display: none !important; \}/, '旧换肤把手在电脑端没有让位 —— 与控制台叠在右侧');
});

// ── ④ 下注沉浸页 ────────────────────────────────────────────────────────────
test('④ 下注沉浸页:顶栏与页脚不渲染', () => {
  assert.match(code(read('src/components/aurora/pc/PcNavClient.tsx')), /if \(isBettingPath\(pathname\)\) return null;/, '下注页顶栏没有隐藏');
  assert.match(code(read('src/components/aurora/pc/PcFooter.tsx')), /if \(isBettingPath\(pathname\)\) return null;/, '下注页页脚没有隐藏');
});

test('④ 正文让位:有顶栏时下移一个栏高,顶栏容器为空时归零', () => {
  assert.match(SHELL, /\.au-shell \{ --au-head-h: var\(--navh\); padding-top: var\(--navh\); \}/, '正文没有给 fixed 顶栏让位 —— 首屏内容会被顶栏盖住');
  assert.match(SHELL, /\.au-shell:has\(> \.pc-navhost:empty\) \{ --au-head-h: 0px; padding-top: 0; \}/, '下注页仍给不存在的顶栏让出 72px');
  assert.match(LAYOUT, /<div className="pc-navhost hidden lg:block"><PcNav /, '顶栏容器不是 .au-shell 下带 pc-navhost 的那一格 —— :empty 判据接不上');
});

// ── ⑤ 「正在接入」 ─────────────────────────────────────────────────────────
test('⑤ 手机弹窗在电脑端让位:事件到达时判屏宽', () => {
  const fb = code(read('src/components/aurora/MobileFeedback.tsx'));
  assert.match(fb, /const onComingSoon = \(event: Event\) => \{\s*[^}]*?if \(isDesktopViewport\(\)\) return;/, '手机「正在接入」弹窗在电脑端也会弹出(且锁住页面滚动)');
  const host = code(read('src/components/aurora/pc/PcToastHost.tsx'));
  assert.match(host, /if \(!isDesktopViewport\(\)\) return;/, '电脑端提示在手机上也会收事件');
  assert.match(LAYOUT, /<PcToastHost \/>/, '根布局没挂电脑端提示 —— 电脑端「正在接入」零反馈');
});

// ── ⑥ 登录弹窗换皮 ──────────────────────────────────────────────────────────
test('⑥ 登录弹窗:电脑端换皮挂点在,品牌行只在电脑端', () => {
  assert.match(code(read('src/components/AuthModal.tsx')), /panelClass="pc-auth-card"/, '登录弹窗没挂 pc-auth-card —— 电脑端换皮失效');
  const form = code(read('src/components/AuthForm.tsx'));
  assert.match(form, /className="pc-auth-brand hidden lg:flex"/, '品牌行不是 hidden lg:flex —— 手机弹窗会多一行');
  assert.match(SHELL, /\.pc-auth-card \{ width: 420px !important;/, '电脑端登录卡片宽度不是原型的 420');
});

// ── ⑦ 个人菜单图标表覆盖每一项 ──────────────────────────────────────────────
test('⑦ 电脑端个人菜单:共用 MENU 的每一项在 emoji 表里都有图标', () => {
  // 表里查不到会退回 MENU 自带的线性图标 —— 不报错,只是那一行和别的行长得不一样(2026-10-05 实机:
  // 新加的「修改密码」显示成一个像放大镜的线稿,其余都是 emoji)。逐项比,不合并成「至少有一项」。
  const menu = code(read('src/components/aurora/UserMenu.tsx'));
  const hrefs = [...menu.matchAll(/\{\s*href:\s*'([^']+)',\s*label:/g)].map((m) => m[1]);
  assert.ok(hrefs.length >= 6, `只从 MENU 解析出 ${hrefs.length} 项,正则多半没匹配上 —— 守卫会空转`);
  const nav = code(read('src/components/aurora/pc/PcNavClient.tsx'));
  const table = nav.match(/const MENU_EMOJI: Record<string, string> = \{([\s\S]*?)\n\};/);
  assert.ok(table, '前置断言:没找到 MENU_EMOJI 表');
  const keys = new Set([...table[1].matchAll(/'([^']+)':\s*'[^']+'/g)].map((m) => m[1]));
  for (const h of hrefs) {
    assert.ok(keys.has(h), `个人菜单「${h}」在电脑端 emoji 表里没有图标 —— 会退回线性图标,和其余项对不齐`);
  }
});
