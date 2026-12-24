import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { V2SurfacesProvider } from '../src/components/v2/common/V2Surfaces';
import { V2BrandProvider } from '../src/components/v2/common/V2Brand';
import { MePage } from '../src/components/v2/pages/me/MePage';
import { v2UsdCents, v2MeRewards, v2SignedUsdCents, V2_ME_REWARDS_FAILED, type V2MeRewards } from '../src/components/v2/pages/me/meView';
import { V2_ME_LEGACY_HREF, V2_ME_LEGACY_ACTION_PREFIX, v2MeLegacyHref } from '../src/components/v2/pages/me/meLegacyLinks';
import { regionFrom } from './sliceAt';

// /v2「我的 · 数据概览」两列接真实数字 + 三列箭头跳旧页(PRD `docs/prd/2026-12-21-v2-me-two-columns.md` §3.4 / §3.6 / §4「旧页跳转」
// 「显示与失败」;任务 X16)。口径与读函数在 `test/playerRewardColumns.test.ts`,行为在 `scripts/e2e-v2-me-columns.ts`。

(globalThis as { React?: typeof React }).React = React;

const read = (p: string) => readFileSync(p, 'utf8');
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/[^\n'"`]*$/gm, '');
const VIEW = 'src/components/v2/pages/me/MePage.tsx';
const PAGE = 'src/app/v2/me/page.tsx';

const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
const render = (rewards?: V2MeRewards) => renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never },
  createElement(V2BrandProvider, { brand: { name: '丁站', wide: null, mark: null } },
    createElement(V2SurfacesProvider, { member: { username: 'x16', balance: '$1.00' }, wide: null,
      children: createElement(MePage, { name: '丁', joinNote: '加入丁站的第1天', vip: null, profit: { 今日: '-500', 近3天: '0', 近7天: '0' }, rewards }) }))));

// ── 显示 ──────────────────────────────────────────────────────────────────

test('两列显示:走 money.ts,不加正号;零 = $0.00(不是「—」)', () => {
  assert.equal(v2UsdCents('0'), '$0.00', '零该显示 $0.00(「—」只表示取数失败)');
  assert.equal(v2UsdCents('12345'), '$123.45');
  assert.equal(v2UsdCents('123456789'), '$1,234,567.89');
  assert.ok(!v2UsdCents('100').startsWith('+'), '两列不加正号(与实际盈亏的 +$ 刻意不同)');
  assert.equal(v2UsdCents('-500'), '-$5.00', '冲正抵成负数时照实显示负号');
  assert.equal(v2SignedUsdCents('100'), '+$1.00', '前置:实际盈亏仍带正号(两种显示分得开)');
});

test('读函数结果 → 浏览器整数串:两列三期逐格转换;失败常量六格全 null', () => {
  const r = v2MeRewards({ rebates: { 今日: 1n, 近3天: 22n, 近7天: 333n }, promos: { 今日: 0n, 近3天: 4n, 近7天: 55n } });
  assert.deepEqual(r, { rebates: { 今日: '1', 近3天: '22', 近7天: '333' }, promos: { 今日: '0', 近3天: '4', 近7天: '55' } });
  assert.deepEqual(V2_ME_REWARDS_FAILED, { rebates: { 今日: null, 近3天: null, 近7天: null }, promos: { 今日: null, 近3天: null, 近7天: null } });
});

test('渲染:手机两格显示当前周期(今日)的数;零显示 $0.00', () => {
  const html = render({ rebates: { 今日: '1234', 近3天: '9', 近7天: '9' }, promos: { 今日: '0', 近3天: '9', 近7天: '9' } });
  assert.match(html, /<div class="f346"><p class="f14" style="line-height:45.0px">\$12\.34<\/p><\/div><div class="f342" data-action="legacy\/rebate"/, '手机「返水返佣」格没显示今日的数');
  assert.match(html, /<div class="f346"><p class="f14" style="line-height:45.0px">\$0\.00<\/p><\/div><div class="f348">/, '手机「彩金优惠」格零没显示 $0.00');
});

test('渲染:取数失败(六格 null)→ 两格都是「—」,不是 0', () => {
  const html = render(V2_ME_REWARDS_FAILED);
  assert.equal((html.match(/<div class="f346"><p class="f14" style="line-height:45.0px">—<\/p>/g) ?? []).length, 2, '手机两格失败没显示「—」');
  assert.ok(!/\$0\.00/.test(html.replace(/-\$5\.00/, '')), '取数失败却显示了 $0.00(编数)');
});

test('实际盈亏负数颜色不变(⑨A):负数与正数同一个格子类,没有另加负数色', () => {
  const html = render(V2_ME_REWARDS_FAILED);
  assert.match(html, /<div class="f341"><p class="f14" style="line-height:45.0px">-\$5\.00<\/p><\/div>/, '负数「实际盈亏」不在原来那个 f341 / f14 格子里');
  assert.doesNotMatch(code(read(VIEW)), /negative|loss|text-red|--au-(?:danger|red)/i, '给负数加了颜色(⑨A 维持正负同色)');
});

// ── 遮挡(X9 #27:同屏所有金额一起藏)── 每一格一条(②⁷)──────────────────

test('遮挡:「返水返佣」显示串经 v2MaskMoney(眼睛按下跟着藏)', () => {
  assert.match(code(read(VIEW)), /rebate: v2MaskMoney\(rebateCents === null \? V2_ME_PENDING : v2UsdCents\(rebateCents\), hidden\),/);
});
test('遮挡:「彩金优惠」显示串经 v2MaskMoney(眼睛按下跟着藏)', () => {
  assert.match(code(read(VIEW)), /bonus: v2MaskMoney\(bonusCents === null \? V2_ME_PENDING : v2UsdCents\(bonusCents\), hidden\),/);
});
test('遮挡:两列取的是当前周期那一格(切周期只换显示)', () => {
  const src = code(read(VIEW));
  assert.match(src, /const rebateCents = rewards\.rebates\[period\];/);
  assert.match(src, /const bonusCents = rewards\.promos\[period\];/);
});

// ── 显示位(手机两格、宽屏两格各一条,②⁷)──────────────────────────────────

test('手机「返水返佣」格显示 {rebate}', () => {
  const mob = regionFrom(code(read(VIEW)), 'function MeMobile', 'function MoreRow', 'MeMobile');
  assert.match(mob, /<div className="f346"><p className="f14" style=\{\{ lineHeight: '45\.0px' \}\}>\{rebate\}<\/p><\/div>\s*<div className="f342" data-action="legacy\/rebate"/);
});
test('手机「彩金优惠」格显示 {bonus}', () => {
  const mob = regionFrom(code(read(VIEW)), 'function MeMobile', 'function MoreRow', 'MeMobile');
  assert.match(mob, /<div className="f346"><p className="f14" style=\{\{ lineHeight: '45\.0px' \}\}>\{bonus\}<\/p><\/div>\s*<div className="f348">/);
});
test('宽屏「返水返佣」格取 rebate', () => {
  const wide = regionFrom(code(read(VIEW)), 'function MeWide', 'export function MePage', 'MeWide');
  assert.match(wide, /\['返水返佣', rebate, 'legacy\/rebate'\]/);
  assert.match(wide, /<strong>\{value\}<\/strong>/);
});
test('宽屏「彩金优惠」格取 bonus', () => {
  const wide = regionFrom(code(read(VIEW)), 'function MeWide', 'export function MePage', 'MeWide');
  assert.match(wide, /\['彩金优惠', bonus, 'legacy\/bonus'\]/);
});
test('宽屏「实际盈亏」格仍取 profit', () => {
  const wide = regionFrom(code(read(VIEW)), 'function MeWide', 'export function MePage', 'MeWide');
  assert.match(wide, /\['实际盈亏', profit, 'info\/盈亏报表'\]/);
});

// ── 三列箭头跳旧页(§3.4;PO 3A)────────────────────────────────────────────

// 期望改判(X2,PRD 2026-12-24-v2-features 第 7 行):实际盈亏原钉「→ 旧站 /account」,新版有了盈亏报表,改走站内入口(下面「实际盈亏」那条钉去向)。
test('跳转常量:返水返佣 → /rebate · 彩金优惠 → /bonus,只剩这两列去旧站;没有一个是 /records(演示假数据页)', () => {
  assert.deepEqual({ ...V2_ME_LEGACY_HREF }, { 'legacy/rebate': '/rebate', 'legacy/bonus': '/bonus' });
  for (const [k, href] of Object.entries(V2_ME_LEGACY_HREF)) {
    assert.notEqual(href, '/records', `${k} 跳到了演示假数据页 /records`);
    assert.ok(!href.startsWith('/records'), `${k} 跳到了 /records 下面`);
  }
  // 前置:/records 确实是演示页(哪天它接了真数据,这条排除可以重新评估)
  assert.match(read('src/app/(promo)/records/page.tsx'), /PromoDemoPage/, '前置变了:/records 不再是演示页');
});

test('跳转:认得的动作给地址,认不出的(含原型链上的名字)不跳', () => {
  assert.equal(v2MeLegacyHref('legacy/rebate'), '/rebate');
  assert.equal(v2MeLegacyHref('legacy/nope'), null);
  assert.equal(v2MeLegacyHref('legacy/__proto__'), null);
  assert.equal(v2MeLegacyHref('legacy/toString'), null);
  assert.equal(V2_ME_LEGACY_ACTION_PREFIX, 'legacy/');
});

test('跳转是整页跳转(window.location.assign),不是 router.push 软跳转', () => {
  const src = code(read(VIEW));
  assert.match(src, /useV2Action\(V2_ME_LEGACY_ACTION_PREFIX, \(a\) => \{\s*const href = v2MeLegacyHref\(a\);\s*if \(href\) window\.location\.assign\(href\);\s*\}\);/);
  assert.doesNotMatch(src, /router\.push\(/, '「我的」页用了软跳转');
  assert.doesNotMatch(src, /'\/(?:account|rebate|bonus|records)'/, '页面组件里散写了旧站地址(应只在 meLegacyLinks.ts)');
});

for (const [action, label] of [['info/盈亏报表', '实际盈亏'], ['legacy/rebate', '返水返佣'], ['legacy/bonus', '彩金优惠']] as const) {
  test(`手机「${label}」标题 + 箭头那一行挂 ${action}`, () => {
    const html = render(V2_ME_REWARDS_FAILED);
    const re = new RegExp(`<div class="f342" data-action="${action}" role="button" tabindex="0"><div class="f34[39]"><p class="f14" style="line-height:34.0px">${label}</p>`);
    assert.match(html, re, `手机「${label}」箭头行没挂动作(点了没反应,#26)`);
  });
  test(`宽屏「${label}」整格按钮挂 ${action}`, () => {
    const wide = regionFrom(code(read(VIEW)), 'function MeWide', 'export function MePage', 'MeWide');
    assert.match(wide, new RegExp(`\\['${label}', \\w+, '${action}'\\]`));
    assert.match(wide, /<button key=\{label\} type="button" data-action=\{action\}>/, `宽屏「${label}」按钮没挂动作`);
  });
}

test('「不含返水」小字只在彩金优惠那一格', () => {
  const html = render(V2_ME_REWARDS_FAILED);
  const wideHtml = html.slice(html.indexOf('profile-metrics'));
  if (wideHtml.length > 20) {
    assert.equal((wideHtml.match(/不含返水/g) ?? []).length, 1);
    assert.match(wideHtml, /data-action="legacy\/bonus"><span class="profile-more">彩金优惠<\/span><strong>—<\/strong><small>不含返水<\/small>/);
  }
  assert.match(code(read(VIEW)), /\{action === 'legacy\/bonus' \? <small>不含返水<\/small> : null\}/);
});

// ── 服务端接线(三期一次取齐、同一个 now、失败 → 「—」)────────────────────────

test('页面:两列与实际盈亏共用同一组窗口(同一个 now、同一个 v2MePeriodWindow)', () => {
  const page = code(read(PAGE));
  assert.match(page, /const windows = Object\.fromEntries\(V2_ME_PERIODS\.map\(\(p\) => \[p, v2MePeriodWindow\(p, now, tz\)\]\)\)/);
  assert.match(page, /memberMoneyTotals\(tenant, user\.id, windows\[p\]\)/, '实际盈亏没用这组窗口');
  assert.match(page, /playerRewardCredits\(tenant, user\.id, windows\)/, '两列没用这组窗口');
  assert.equal((page.match(/playerRewardCredits\(/g) ?? []).length, 1, '两列不是一次取齐(调了不止一次)');
  assert.equal((page.match(/new Date\(\)/g) ?? []).length, 1, '页面里有两个「此刻」');
});

test('页面:两列取数失败 → 六格「—」+ 服务端日志(带列名与周期),不编数', () => {
  const page = code(read(PAGE));
  assert.match(page, /playerRewardCredits\(tenant, user\.id, windows\)\.then\(v2MeRewards, \(e: unknown\): V2MeRewards => \{\s*console\.error\(`\[playerUiV2\] 个人中心取「返水返佣 \/ 彩金优惠 · \$\{V2_ME_PERIODS\.join\(' \/ '\)\}」失败,两列六格显示「—」`, e\);\s*return V2_ME_REWARDS_FAILED;/);
  assert.match(page, /rewards=\{rewards\}/, '没把两列传给 MePage');
});

test('刷新:沿用 router.refresh() 重跑服务端(两列也随之重取),不新增接口', () => {
  assert.match(code(read(VIEW)), /setBalance\(formatUsdCents\(r\.data\.balance\)\);\s*router\.refresh\(\);/);
  assert.doesNotMatch(code(read(VIEW)), /fetch\(|playerRewardCredits/, '浏览器端自己去取两列');
});
