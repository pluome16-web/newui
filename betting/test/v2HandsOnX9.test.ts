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
import { HomeMobile, type HomeMobileProps } from '../src/components/v2/pages/home/HomeMobile';
import { HomeWide } from '../src/components/v2/pages/home/HomeWide';
import V2AuthView from '../src/components/v2/pages/auth/V2AuthView';
import { isAdminSurface } from '../src/lib/adminSides';
import { playerSiteMeta } from '../src/lib/siteMeta';
import { repoFiles } from './scanFiles';
import { regionFrom } from './sliceAt';

// X9 · /v2 玩家端收口前七处(PO 实机清单 HS4 裁定 B 项,D-706;走查原表 verify/T09/walkthrough.md 的 #7 #11 #20 #22 #27 #32 #33)。
// 每条至少一条会红的断言,报错文案以「#编号」开头。X9 新加的两个纯函数(`v2GuestDepositHref` / `v2MaskMoney`)用**动态导入**取:
// 修前它们不存在时,只让用到它们的那几条各自红(点名编号),不把整份文件一起炸掉。

(globalThis as { React?: typeof React }).React = React;

const read = (p: string) => readFileSync(p, 'utf8');
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/[^\n'"`]*$/gm, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');

type ShellActions = typeof import('../src/components/v2/common/shellActions');
async function shellFn<K extends keyof ShellActions>(n: string, name: K): Promise<ShellActions[K]> {
  const mod = (await import('../src/components/v2/common/shellActions')) as Partial<ShellActions>;
  const fn = mod[name];
  assert.ok(fn !== undefined, `${n} 外壳公共逻辑 common/shellActions.ts 里没有 ${String(name)}(口径没收进外壳)`);
  return fn as ShellActions[K];
}

const MEMBER: NonNullable<V2Member> = { username: 'x9-fixture-user', balance: '$12,345.60' };
const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
function inShell(child: ReactElement, member: V2Member = MEMBER): string {
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never },
    createElement(V2BrandProvider, { brand: { name: '己站', wide: null, mark: null } },
      createElement(V2SurfacesProvider, { member, wide: null, children: child }))));
}
const mobile = (p: Partial<HomeMobileProps> = {}) => renderToStaticMarkup(createElement(HomeMobile, {
  member: null, banners: [], awards: { kind: 'loading' }, awardsPaused: false, unread: 0, notice: null, ...p,
}));
const wide = (banners: Array<{ href: string; mobile: string; desk: string }>) =>
  renderToStaticMarkup(createElement(HomeWide, { banners, awards: { kind: 'ready', cards: [] } }));

/** 取开标签:`<tag ... class="cls" ...>`(只认 class 完全相等)。 */
function openTag(html: string, cls: string): string | null {
  const m = new RegExp(`<[a-z]+ [^>]*class="${cls}"[^>]*>`).exec(html);
  return m ? m[0] : null;
}

// ── #7 宽屏没有横幅时不留空框 ──────────────────────────────────────────────

test('#7 宽屏:租户一条横幅都没有 → 不画横幅框(.pc-hero 不出现),两张卡改成同一行等比铺满', () => {
  const html = wide([]);
  assert.ok(!html.includes('pc-hero'), '#7 没有横幅时宽屏首页还画了横幅框 .pc-hero(D-706:一条都没有时不显示)');
  const feature = openTag(html, 'pc-feature');
  const rail = openTag(html, 'pc-feature-rail');
  assert.ok(feature && rail, '#7 宽屏首页的 .pc-feature / .pc-feature-rail 结构不在了');
  // 两栏网格(900fr/364fr)按原样留着就会在左边留洞:没有横幅时网格要撤掉
  assert.match(feature, /style="display:block;aspect-ratio:auto"/, '#7 没有横幅时 .pc-feature 仍是两栏网格(左栏空着 = 留洞)');
  assert.match(rail, /grid-template-columns:209fr 103fr/, '#7 没有横幅时两张卡没改成同一行(列宽之比要等于两卡高度的反比 209:103,才同高)');
  for (const [cls, ratio] of [['pc-promo', '3185 / 901'], ['pc-download', '3185 / 1829']] as const) {
    const tag = openTag(html, cls) ?? '';
    assert.match(tag, new RegExp(`container-type:inline-size;aspect-ratio:${ratio}`), `#7 没有横幅时 .${cls} 没按原宽高比等比放大(会被拉变形)`);
  }
});

test('#7 宽屏:有横幅时照旧两栏(横幅 + 右栏),收拢用的行内样式一处都不带', () => {
  const html = wide([{ href: '#', mobile: '/m', desk: '/d' }]);
  assert.match(html, /<div class="pc-hero"[^>]*aria-roledescription="轮播图"/, '#7 有横幅时宽屏横幅没画');
  for (const cls of ['pc-feature', 'pc-feature-rail', 'pc-promo', 'pc-download']) {
    assert.ok(!/style=/.test(openTag(html, cls) ?? 'style='), `#7 有横幅时 .${cls} 也带了「没有横幅」那套行内样式`);
  }
});

// ── #11 两宽统一「近期获奖」──────────────────────────────────────────────

// 勘误(X13 · D-712 6①B):原先用空列表(`wide([])`)与取数前(`mobile()`)渲染来查标题。PO 定「近期获奖有数据才出现」后,
// 无数据时两端整块不画、标题也不在,原写法红是红错了(#11 钉的是「两宽同一个词」,与有没有数据无关)。改为喂一条获奖数据再查;断言本身不变。
test('#11 宽屏首页标题与读屏名都是「近期获奖」(与手机同一个词)', () => {
  const awards = { kind: 'ready' as const, cards: [{ id: 'r1', code: 'dice', game: 'Dice', player: 'p2***', amount: '$1.00', bet: '$1.00', multiplier: '60X' }] };
  const html = renderToStaticMarkup(createElement(HomeWide, { banners: [], awards }));
  assert.match(html, /<h2 class="pc-win-title">[^<]*<img[^>]*>近期获奖<\/h2>/, '#11 宽屏首页标题不是「近期获奖」');
  assert.match(html, /<section class="pc-wins" aria-label="近期获奖">/, '#11 宽屏获奖列表的读屏名不是「近期获奖」');
  assert.match(mobile({ awards }), /<p class="f42"[^>]*>近期获奖<\/p>/, '#11 前提变了:手机标题不是「近期获奖」');
});

test('#11 数同类:/v2 源码里不再有「近期获胜」(注释豁免)', () => {
  const files = repoFiles(/^src\/(?:components\/v2|app\/v2)\/.*\.tsx?$/);
  assert.ok(files.length >= 40, `#11 只扫到 ${files.length} 个 /v2 源码文件 —— 扫描面塌了`);
  const hits = files.filter((f) => code(read(f)).includes('近期获胜'));
  assert.deepEqual(hits, [], `#11 这些 /v2 文件还写着「近期获胜」:${hits.join(' ')}`);
});

// ── #20 访客点「充值」与「我的」同口径:直接去登录,登录后回原处 ───────────────

test('#20 访客点充值(底栏 deposit / 钱包 wallet-deposit)→ /v2/login?next=<点的那一页>;已登录 / 别的动作不管', async () => {
  const href = await shellFn('#20', 'v2GuestDepositHref');
  assert.equal(href('deposit', false, '/v2/offers'), '/v2/login?next=%2Fv2%2Foffers', '#20 访客在优惠页点充值没去登录(或登录后回不到优惠页)');
  assert.equal(href('deposit', false, '/v2/games/slots?x=1'), '/v2/login?next=%2Fv2%2Fgames%2Fslots%3Fx%3D1', '#20 回跳地址丢了查询串');
  assert.equal(href('wallet-deposit', false, '/v2/me'), '/v2/login?next=%2Fv2%2Fme', '#20 钱包「充值」访客口径与底栏不同');
  assert.equal(href('deposit', false, '//evil.example'), '/v2/login?next=%2Fv2', '#20 回跳地址没过 safeV2Next');
  assert.equal(href('deposit', true, '/v2/offers'), null, '#20 已登录点充值也被送去登录了(应照旧弹「暂未开放」)');
  for (const a of ['account', 'offers', 'info/提款', 'share']) assert.equal(href(a, false, '/v2'), null, `#20 「${a}」被当成充值了`);
});

test('#20 接线:外壳分派第一步就判访客充值、router.push 去登录(排在「暂未开放」弹层之前,否则还是弹「请先登录」)', () => {
  const src = code(read('src/components/v2/common/V2Surfaces.tsx'));
  const d = regionFrom(src, 'const dispatch = useCallback', '}, [member', '#20 外壳分派');
  const guest = d.indexOf('v2GuestDepositHref(action, member !== null, `${window.location.pathname}${window.location.search}`)');
  assert.ok(guest >= 0, '#20 外壳分派里没按「当前页地址」判访客充值');
  assert.ok(guest < d.indexOf('v2ActionTarget('), '#20 访客充值的判断排在公共分派(「请先登录」弹层)之后');
  assert.match(d, /if \(guestDeposit\) \{ router\.push\(guestDeposit\); return; \}/, '#20 访客充值算出了登录地址却没跳');
});

// ── #22 直开 /v2/login(手机):遮罩 ────────────────────────────────────────
// 勘误(X12 · D-712):原判定「手机直开登录 / 注册不画灰遮罩」(X9 #22,理由:登录卡在 #stage、遮罩后面没有页面、底栏浮在遮罩上可点)
// 被 PO 推翻(§7 Q11 5①B:照设计稿盖在首页上、遮罩盖住底栏)。那条理由的两个前提 —— 背后没有页面、底栏在遮罩之上 —— 随 X12 一并消失
// (背后挂手机首页;浮层层级 6 压住底栏 3,底栏设 inert)。新期望:遮罩在,且在浮层 .auth-cover 里;「×」仍在卡片右上角。
// 浮层 / 背后首页的完整结构由 test/v2AuthCover.test.ts「X12-①」钉。
test('#22 手机直开登录 / 注册:照设计稿画灰遮罩 auth-shade(点遮罩关闭),关闭仍有卡片右上角「×」', () => {
  for (const mode of ['login', 'register'] as const) {
    const html = inShell(createElement(V2AuthView, { mode, next: null, banners: [] }), null);
    assert.match(html, /class="f162 board auth-board"/, `#22 ${mode}:手机登录卡没渲染(前提变了)`);
    assert.match(html, /<div class="auth-cover"><div class="f162 board auth-board" data-screen="(?:login|register)"><div class="f163 auth-shade" data-action="close-auth"><\/div>/, `#22 ${mode}:手机直开没画设计稿那层灰遮罩 auth-shade(或不在浮层里)`);
    assert.match(html, /class="f169" data-action="close-auth" role="button" tabindex="0" aria-label="关闭"/, `#22 ${mode}:卡片上的关闭按钮没了`);
  }
});

// ── #27 「隐藏余额」:一处切换,同屏所有金额一起藏 ───────────────────────────

test('#27 口径:v2MaskMoney —— 藏着一律显示点,不藏原样;点的样子只在外壳一份', async () => {
  const mask = await shellFn('#27', 'v2MaskMoney');
  const dots = await shellFn('#27', 'V2_BALANCE_MASK');
  assert.equal(mask('$12,345.60', true), dots, '#27 藏着时金额没换成点');
  assert.equal(mask('$12,345.60', false), '$12,345.60', '#27 不藏时金额被改了');
  const files = repoFiles(/^src\/(?:components\/v2|app\/v2)\/.*\.tsx?$/).filter((f) => code(read(f)).includes('••••••'));
  assert.deepEqual(files, ['src/components/v2/common/shellActions.ts'], `#27 遮挡的点不止外壳一份:${files.join(' ')}`);
});

test('#27 状态只在外壳一份:眼睛切外壳的 balanceHidden,「我的」页不再自己记', () => {
  const shell = code(read('src/components/v2/common/V2Surfaces.tsx'));
  assert.match(shell, /const \[balanceHidden, setBalanceHidden\] = useState\(false\);/, '#27 外壳里没有「隐藏余额」那一份状态');
  assert.match(shell, /balanceHidden, setBalanceHidden,\s*\}\), \[[^\]]*balanceHidden\]\);/, '#27 外壳没把「隐藏余额」给到页面(或改了它页面不重渲)');
  assert.doesNotMatch(shell, /localStorage|sessionStorage/, '#27 「隐藏余额」被持久化了(D-706:沿用改前,刷新即恢复,不新加持久化)');
  const me = code(read('src/components/v2/pages/me/MePage.tsx'));
  assert.match(me, /const \{ member, notice, balanceHidden: hidden, setBalanceHidden: setHidden \} = useV2Surfaces\(\);/, '#27 「我的」页的眼睛没切外壳那一份');
  assert.doesNotMatch(me, /useState\(false\)/, '#27 「我的」页又自己记了一份遮挡状态');
  assert.match(me, /useEffect\(\(\) => \(\) => setHidden\(false\), \[setHidden\]\);/, '#27 离开「我的」页没恢复显示(改前状态随页面卸载丢掉,不许把「藏着」带到别的页)');
});

test('#27 同屏每一处金额都跟「隐藏」走:宽屏右上角余额 · 钱包余额 · 实际盈亏 · 手机首页用户卡余额', () => {
  const pc = code(read('src/components/v2/shell/PcFrame.tsx'));
  assert.match(pc, /const \{ member, setPcBodyEl, balanceHidden \} = useV2Surfaces\(\);/, '#27 宽屏顶栏没读外壳的「隐藏余额」');
  assert.match(pc, /<strong>\{v2MaskMoney\(member\.balance \?\? '—', balanceHidden\)\}<\/strong>/, '#27 宽屏右上角余额不跟「隐藏」走(点眼睛只藏了钱包余额)');
  const me = code(read('src/components/v2/pages/me/MePage.tsx'));
  assert.match(me, /balance: v2MaskMoney\(shown\.balance, hidden\),/, '#27 钱包余额不跟「隐藏」走');
  assert.match(me, /profit: v2MaskMoney\(shown\.profit, hidden\),/, '#27 「实际盈亏」不跟「隐藏」走');
  assert.match(me, /const shown = \{ balance, profit: cents === null \? V2_ME_PENDING : v2SignedUsdCents\(cents\) \};/, '#27 遮挡前的显示串不是钱包余额 / 实际盈亏那两份');
  for (const v of ['<p className="f322">{balance}</p>', '<output><span>{balance}</span></output>']) {
    assert.ok(me.includes(v), `#27 「我的」页钱包余额没直接显示已遮挡的那一份(${v})`);
  }
  // 所有显示玩家余额的地方:不经 v2MaskMoney 直接画 member.balance 的,一处都不许有
  for (const f of repoFiles(/^src\/(?:components\/v2|app\/v2)\/.*\.tsx$/)) {
    let raw = code(read(f)).replace(/v2MaskMoney\(member\.balance/g, '').replace(/useState<string>\(member\?\.balance/g, '');
    // 勘误(D-769 / D-777):「我的」页余额卡要跟着外壳变,只为这一页放行「读出来写进 balance 状态」这一句;
    // 读到的值只许出现在那个 effect 里 —— 画出来的仍是上面断言过的遮挡后那一份。
    if (f.endsWith('pages/me/MePage.tsx')) {
      raw = raw.replace('const shellBalance = member?.balance;', '');
      const rest = raw.replace('useEffect(() => setBalance(shellBalance ?? V2_ME_PENDING), [shellBalance]);', '');
      assert.ok(!rest.includes('shellBalance'), '#27 「我的」页把外壳余额用在了写状态以外的地方(可能绕过遮挡直接画出来)');
    }
    assert.ok(!/member\??\.balance/.test(raw), `#27 ${f} 直接画了 member.balance,没经 v2MaskMoney(点眼睛它不会藏)`);
  }
  assert.match(code(read('src/components/v2/pages/home/HomePage.tsx')), /moneyHidden=\{balanceHidden\}/, '#27 首页用户卡没拿到外壳的「隐藏余额」');
  const hidden = mobile({ member: MEMBER, moneyHidden: true });
  assert.ok(!hidden.includes('$12,345.60') && hidden.includes('••••••'), '#27 藏着时手机首页用户卡仍显示余额');
  assert.ok(mobile({ member: MEMBER }).includes('$12,345.60'), '#27 不藏时手机首页用户卡余额不见了');
});

test('#27 不藏时(外壳默认)宽屏顶栏照常显示余额 —— 遮挡不是默认开着', () => {
  const html = inShell(createElement(PcFrame));
  assert.match(html, /<span>x9-fixture-user<strong>\$12,345\.60<\/strong><\/span>/, '#27 外壳默认就把顶栏余额藏了');
});

// ── #32 标签页标题统一带本租户品牌名 ────────────────────────────────────────

test('#32 /v2 每一页都不自己写标签页标题:一律沿用根布局的本租户品牌名(与首页 / 大厅同一份)', () => {
  const pages = repoFiles(/^src\/app\/v2\/.*(?:page|layout)\.tsx$/);
  for (const f of ['src/app/v2/page.tsx', 'src/app/v2/offers/page.tsx', 'src/app/v2/me/page.tsx', 'src/app/v2/(auth)/login/page.tsx', 'src/app/v2/(auth)/register/page.tsx', 'src/app/v2/games/[cat]/page.tsx']) {
    assert.ok(pages.includes(f), `#32 ${f} 不在扫描面里 —— 扫描面塌了`);
  }
  for (const f of pages) {
    assert.doesNotMatch(code(read(f)), /export\s+(?:const\s+metadata\b|(?:async\s+)?function\s+generateMetadata\b)/,
      `#32 ${f} 自己写了标签页标题(metadata / generateMetadata),浏览器标签不带本租户品牌名`);
  }
});

test('#32 根布局给 /v2 的标题 = 本租户品牌名(按 Host 解析租户),/v2 不被当成后台跳过', () => {
  const layout = code(read('src/app/layout.tsx'));
  const fn = regionFrom(layout, 'export async function generateMetadata', '\n}', '#32 根布局 generateMetadata');
  assert.match(fn, /return playerSiteMeta\(tenantBrandName\(await resolveTenant\(\)\)\);/, '#32 根布局标题不是本租户品牌名');
  for (const p of ['/v2', '/v2/offers', '/v2/me', '/v2/login', '/v2/register', '/v2/games/slots']) {
    assert.equal(isAdminSurface(p), false, `#32 ${p} 被当成后台,根布局不给它品牌名标题`);
  }
  assert.equal(playerSiteMeta('己巳测试站').title, '己巳测试站', '#32 前提变了:玩家端标题不再是品牌名本身');
});

// ── #33 APP 下载卡不画空白二维码框 ──────────────────────────────────────────

test('#33 手机首页 APP 下载卡:没有二维码就不画那块方框(访客 / 已登录两版)', () => {
  for (const member of [null, MEMBER]) {
    const html = mobile({ member });
    assert.match(html, /class="f66 download-block"/, '#33 APP 下载卡不在了(前提变了)');
    assert.ok(!/class="f7[567]"/.test(html), `#33 ${member ? '已登录' : '访客'}版 APP 下载卡还画着空白二维码框(f75/f76/f77)`);
  }
});
