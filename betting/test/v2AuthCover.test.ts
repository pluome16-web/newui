import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { V2SurfacesProvider, type V2Member } from '../src/components/v2/common/V2Surfaces';
import { V2BrandProvider } from '../src/components/v2/common/V2Brand';
import Dock from '../src/components/v2/common/Dock';
import { sideState } from '../src/components/v2/shell/PcFrame';
import V2AuthView from '../src/components/v2/pages/auth/V2AuthView';
import AuthPc from '../src/components/v2/pages/auth/AuthPc';
import type { AuthUi } from '../src/components/v2/pages/auth/V2AuthView';

// X12 · /v2 手机登录 / 注册照设计稿盖在首页上(PO D-712 · §7 Q11 5①B)+「记住密码」→「记住账号」(5④B)。
// 推翻 D-678 ①(手机登录卡放 #stage)与 X9 #22(不画遮罩)。报错文案以「X12-①…④」开头,对应任务卡第 2 节第 6 项。
// 渲染断言用 react-dom/server 直出:首渲染 = 服务端直出 = 水合首帧(useEffect 不跑),
// 所以 ② 这里看到的就是「服务端直出的 HTML 里有没有表单」。

(globalThis as { React?: typeof React }).React = React;

const read = (p: string) => readFileSync(p, 'utf8');
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/[^\n'"`]*$/gm, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');

const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
function inShell(child: ReactElement, wide: boolean | null, member: V2Member = null, pathname = '/v2/login'): string {
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never },
    createElement(PathnameContext.Provider, { value: pathname },
      createElement(V2BrandProvider, { brand: { name: '己站', wide: null, mark: null } },
        createElement(V2SurfacesProvider, { member, wide, children: child })))));
}

const SLIDES = [{ href: '/promotions', mobile: '/api/games/image/x12-m1', desk: '/api/games/image/x12-d1' }];
// banners 是本单新加的入参:修前的 V2AuthView 不认它(类型上用 as 过渡,修前跑「先证明量具」时也能编过)。
const authView = (mode: 'login' | 'register') =>
  createElement(V2AuthView, { mode, next: null, banners: SLIDES } as Parameters<typeof V2AuthView>[0]);

/** 从 `<div class="auth-cover"` 开始,按 div 配平取出整个浮层的 HTML(取不到 = null)。 */
function coverHtml(html: string): string | null {
  const start = html.search(/<div class="auth-cover"/);
  if (start < 0) return null;
  const re = /<(\/?)div\b[^>]*>/g;
  re.lastIndex = start;
  let depth = 0;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(start, re.lastIndex);
  }
  return null;
}

// ── ① 手机直开:登录卡在浮层里、背后是手机首页、有遮罩 ─────────────────────────

for (const mode of ['login', 'register'] as const) {
  for (const wide of [null, false] as const) {
    test(`X12-① 手机直开 /v2/${mode}(wide=${wide}):登录卡在浮层 .auth-cover 里、浮层里有遮罩 auth-shade、浮层之后挂着手机首页`, () => {
      const html = inShell(authView(mode), wide);
      const cover = coverHtml(html);
      assert.ok(cover, `X12-① ${mode}:没有浮层 .auth-cover(登录卡还铺在 #stage 的文档流里,D-678 ① 的旧写法)`);
      assert.match(cover, /<div class="f162 board auth-board" data-screen="(?:login|register)"/, `X12-① ${mode}:浮层里没有设计稿那块 auth-board`);
      assert.match(cover, /<div class="f163 auth-shade" data-action="close-auth"/, `X12-① ${mode}:浮层里没有设计稿灰遮罩 f163 auth-shade(点遮罩关闭)`);
      assert.match(cover, /class="f164 auth-sheet"[^>]*role="dialog"/, `X12-① ${mode}:登录卡 auth-sheet 不在浮层里`);
      assert.ok(cover.indexOf('auth-shade') < cover.indexOf('auth-sheet'), `X12-① ${mode}:遮罩画在卡片上面了(设计稿遮罩在前、卡片在后)`);
      const rest = html.slice(html.indexOf(cover) + cover.length);
      assert.match(rest, /<div class="f0 board home-board" data-screen="guest"[^>]*data-auth-behind=""/, `X12-① ${mode}:浮层背后没挂手机首页(访客版 home-board,带 data-auth-behind)`);
      assert.ok(rest.includes('src="/api/games/image/x12-m1"'), `X12-① ${mode}:背后首页的横幅不是页面传进来的那一份(服务端 loadV2BannerSlides)`);
      assert.ok(!cover.includes('home-board'), `X12-① ${mode}:首页画进了浮层里面`);
      // 背后首页的近期获奖不取数(恒 loading);X13 · D-712(6①B)起没数据整块不画 —— 背后首页不该留一块空的获奖区。
      assert.ok(!/aria-label="近期获奖"|award-heading/.test(rest), `X12-① ${mode}:背后首页画出了空的近期获奖块`);
    });
  }
}

test('X12-① 宽屏(wide=true)首帧:手机浮层与手机首页都不出(宽屏走 #auth-layer + HomeWideBackdrop,首帧均为 null)', () => {
  for (const mode of ['login', 'register'] as const) {
    const html = inShell(authView(mode), true);
    assert.ok(!html.includes('auth-cover'), `X12-① ${mode}:宽屏还画了手机浮层`);
    assert.ok(!html.includes('home-board'), `X12-① ${mode}:宽屏还画了手机首页`);
  }
});

test('X12-① 浮层锁住底下:外壳给 #stage 内浮层一档(锁底栏 / 宽屏骨架 / 滚动、背后首页设 inert),#stage 本身不锁', () => {
  const s = code(read('src/components/v2/common/V2Surfaces.tsx'));
  assert.match(s, /const locked = panel !== null \|\| authOpen \|\| authCover;/, 'X12-① 浮层开着时外壳没把底栏 / 滚动算进锁定');
  assert.match(s, /for \(const id of \['pc', 'dock'\]\) app\.querySelector\(`#\$\{id\}`\)\?\.toggleAttribute\('inert', locked\);/, 'X12-① 浮层开着时底栏没设 inert(遮罩下还能被键盘聚焦)');
  assert.match(s, /app\.querySelector\('#stage'\)\?\.toggleAttribute\('inert', panel !== null \|\| authOpen\);/, 'X12-① #stage 的锁把手机浮层也锁了(浮层就在 #stage 里)');
  assert.match(s, /querySelectorAll\('#stage \[data-auth-behind\]'\)\.forEach\(\(el\) => el\.toggleAttribute\('inert', authCover\)\)/, 'X12-① 背后首页没设 inert');
});

// ── ② 服务端直出的 HTML 里就有表单(D-678 ① 原来的理由,保住)─────────────────────

test('X12-② 服务端直出 /v2/login(wide 未判定):HTML 里就有账号、密码两个输入框', () => {
  const html = inShell(authView('login'), null);
  assert.match(html, /<input class="entry" data-field="user" aria-label="账号" autoComplete="username"/, 'X12-② 登录页直出 HTML 里没有账号输入框(表单要等客户端挂载后才出)');
  assert.match(html, /<input class="entry" data-field="pass" aria-label="密码" autoComplete="current-password"[^>]*type="password"/, 'X12-② 登录页直出 HTML 里没有密码输入框(表单要等客户端挂载后才出)');
});

test('X12-② 服务端直出 /v2/register(wide 未判定):HTML 里就有账号、密码、确认密码三个输入框', () => {
  const html = inShell(authView('register'), null);
  for (const [f, label] of [['user', '账号'], ['pass', '密码'], ['again', '确认密码']] as const) {
    assert.match(html, new RegExp(`<input class="entry" data-field="${f}" aria-label="${label}"`), `X12-② 注册页直出 HTML 里没有「${label}」输入框(表单要等客户端挂载后才出)`);
  }
});

// ── ③ 底栏「首页」在登录 / 注册页选中,与宽屏侧栏同一份名单 ─────────────────────

for (const p of ['/v2/login', '/v2/register']) {
  test(`X12-③ 底栏在 ${p} 选中「首页」(背后挂的是首页,同设计稿);宽屏侧栏同样选中`, () => {
    const html = inShell(createElement(Dock), null, null, p);
    assert.match(html, /aria-label="首页" aria-current="page"/, `X12-③ 底栏在 ${p} 没选中「首页」`);
    assert.equal((html.match(/aria-current="page"/g) ?? []).length, 1, `X12-③ 底栏在 ${p} 选中了不止一项`);
    assert.equal(sideState(p).primary, 'home', `X12-③ 宽屏侧栏在 ${p} 没选中「首页」`);
  });
}

test('X12-③ 底栏不是到处选中首页:/v2/offers 选优惠、/v2/login/x 一项不选', () => {
  assert.match(inShell(createElement(Dock), null, null, '/v2/offers'), /aria-label="优惠" aria-current="page"/);
  assert.ok(!inShell(createElement(Dock), null, null, '/v2/login/x').includes('aria-current'), 'X12-③ 不认识的地址也选中了');
});

test('X12-③ 一份名单:底栏与侧栏都调 homeBehind.ts 的 v2NavActive,两处都不自己写 /v2/login 名单', () => {
  const dock = code(read('src/components/v2/common/Dock.tsx'));
  const pc = code(read('src/components/v2/shell/PcFrame.tsx'));
  const shared = code(read('src/components/v2/pages/auth/homeBehind.ts'));
  // 先查「另写名单」再查接线:另写一份时报错点名的是名单(证伪 F3 要看到的那一句)。
  for (const [f, s] of [['Dock.tsx', dock], ['PcFrame.tsx', pc]] as const) {
    assert.ok(!/\/v2\/(?:login|register)/.test(s), `X12-③ ${f} 里另写了一份登录 / 注册地址名单(与 homeBehind.ts 并存)`);
    assert.match(s, /import \{ v2NavActive \} from '@\/components\/v2\/pages\/auth\/homeBehind';/, `X12-③ ${f} 没从 homeBehind.ts 引 v2NavActive`);
  }
  assert.match(dock, /const active = v2NavActive\(usePathname\(\) \?\? ''\);/, 'X12-③ 底栏选中态没调共用的 v2NavActive');
  assert.match(pc, /const dock = v2NavActive\(pathname\);/, 'X12-③ 侧栏选中态没调共用的 v2NavActive');
  assert.match(shared, /export const V2_AUTH_HOME_BEHIND: readonly string\[\] = \['\/v2\/login', '\/v2\/register'\];/, 'X12-③ 名单不在 homeBehind.ts');
  assert.match(shared, /return V2_AUTH_HOME_BEHIND\.includes\(pathname\) \? 'home' : v2DockActive\(pathname\);/, 'X12-③ v2NavActive 不是「名单内 → 首页,其余取 v2DockActive」');
});

// ── ④「记住账号」:手机、宽屏各一条(一条断言盖两处会漏,②⁷)──────────────────

test('X12-④ 手机登录卡:勾选项文案与读屏名都是「记住账号」,不再出现「记住密码」', () => {
  const html = inShell(authView('login'), null);
  assert.match(html, /data-action="check\/remember" role="checkbox" tabindex="0" aria-label="记住账号"/, 'X12-④ 手机「记住账号」读屏名不对');
  assert.match(html, /<p class="f14" style="line-height:36.0px">记住账号<\/p>/, 'X12-④ 手机勾选项文案不是「记住账号」');
  assert.ok(!html.includes('记住密码'), 'X12-④ 手机登录卡还写着「记住密码」(实际只记账号名)');
});

const PC_UI: AuthUi = {
  mode: 'login', username: '', password: '', confirmPassword: '', telegram: '', captcha: '', refCode: '', token: '', recoveryCode: '',
  needTwoFactor: false, showPass: false, showAgain: false, remember: false, agreed: false, busy: false, error: null, errorSeq: 0,
  captchaSrc: null, set: () => {},
};

test('X12-④ 宽屏登录弹窗:勾选项(读屏名取自文字)是「记住账号」,不再出现「记住密码」', () => {
  const html = renderToStaticMarkup(createElement(AuthPc, { ui: PC_UI, onEnter: () => {} }));
  assert.match(html, /<button type="button" role="checkbox" aria-checked="false" data-action="check\/remember"><i><\/i>记住账号<\/button>/, 'X12-④ 宽屏勾选项文案不是「记住账号」');
  assert.ok(!html.includes('记住密码'), 'X12-④ 宽屏登录弹窗还写着「记住密码」(实际只记账号名)');
});

// ── 关闭去向(卡第 2 节第 1 项):有站内上一页回上一页,否则回 /v2;手机遮罩 / ×、宽屏同一个 close ──

test('X12 关闭:close = 有站内上一页(外壳 canGoBack)就 router.back(),否则 router.push(V2_HOME);手机与宽屏共用这一个', () => {
  const view = code(read('src/components/v2/pages/auth/V2AuthView.tsx'));
  assert.match(view, /const close = useCallback\(\(\) => \{\s*if \(canGoBack\(\)\) router\.back\(\);\s*else router\.push\(V2_HOME\);\s*\}, \[router, canGoBack\]\);/, 'X12 关闭去向不是「有上一页回上一页,否则回 /v2」');
  assert.match(view, /<V2AuthLayer onClose=\{close\}>/, 'X12 宽屏关闭没用同一个 close');
  assert.match(view, /<V2AuthCover onClose=\{close\}>/, 'X12 手机关闭没用同一个 close');
});
