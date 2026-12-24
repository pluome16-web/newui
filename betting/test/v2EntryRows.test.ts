import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { V2SurfacesProvider, type V2Member } from '../src/components/v2/common/V2Surfaces';
import { V2BrandProvider } from '../src/components/v2/common/V2Brand';
import PcFrame, { PcMenuRow, V2_UNREAD_EVENT, createV2UnreadSync } from '../src/components/v2/shell/PcFrame';
import { MePage } from '../src/components/v2/pages/me/MePage';
import { v2MeLegacyHref } from '../src/components/v2/pages/me/meLegacyLinks';
import { V2_SUPPORT_ACTION } from '../src/lib/v2/entries';
import { v2ActionTarget } from '../src/lib/v2/actions';

// /v2 登录后的入口补齐(v2-features X2 · D-772):手机「我的」与宽屏侧栏各补「联系客服 · 消息 · 公告」,
// 宽屏「消息」带未读数,「实际盈亏」进新版盈亏报表。点击、未读数与接口一致、访客登录后回到原页由实机验(verify/X2)。

(globalThis as { React?: typeof React }).React = React;
const code = (p: string) => readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const FRAME = 'src/components/v2/shell/PcFrame.tsx';

const MEMBER: V2Member = { username: 'x2-fixture', balance: '$1.00' };
const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
const inShell = (child: ReactElement, member: V2Member) => renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never },
  createElement(V2BrandProvider, { brand: { name: '丙站', wide: null, mark: null } },
    createElement(V2SurfacesProvider, { member, wide: null, children: child }))));
const sidebar = (member: V2Member) => {
  const html = inShell(createElement(PcFrame), member);
  const at = html.indexOf('个人中心</button></h2>');
  assert.ok(at > 0, '侧栏「个人中心」那一栏不见了');
  return html.slice(at, html.indexOf('</nav>', at));
};
const phone = () => {
  const html = inShell(createElement(MePage, { name: '丙', joinNote: '第1天', vip: null, profit: { 今日: '0', 近3天: '0', 近7天: '0' } as never }), MEMBER);
  const at = html.indexOf('更多功能');
  assert.ok(at > 0, '手机「更多功能」不见了');
  return html.slice(at);
};
const actions = (html: string) => [...html.matchAll(/data-action="([^"]+)"/g)].map((m) => m[1]);

const ADDED = ['info/联系客服', 'info/消息', 'info/公告'];

test('宽屏侧栏:原来五行原样在前,后面接联系客服、消息、公告;已登录与访客一样', () => {
  for (const m of [MEMBER, null]) {
    assert.deepEqual(actions(sidebar(m)), ['info/TG小程序', 'share', 'info/安全中心', 'info/APP下载', 'info/新手教程', ...ADDED]);
  }
});

test('手机「我的」:原来六行原样在前,后面接联系客服、消息、公告', () => {
  assert.deepEqual(actions(phone()), ['info/TG小程序', 'share', 'info/安全中心', 'info/APP下载', 'info/新手教程', 'logout', ...ADDED]);
  for (const a of ADDED) assert.match(phone(), new RegExp(`data-action="${a}"[\\s\\S]*?<p class="f359">${a.slice(5)}</p>`));
});

test('三个入口点了去哪:客服就地打开;消息、公告各进自己的页签,访客先登录再回到那一页', () => {
  assert.equal(ADDED[0], V2_SUPPORT_ACTION, '与外壳接的不是同一个动作,点了没反应');
  assert.deepEqual(v2ActionTarget('info/消息', true), { kind: 'href', href: '/v2/messages' });
  assert.deepEqual(v2ActionTarget('info/公告', true), { kind: 'href', href: '/v2/messages?tab=notices' });
  assert.deepEqual(v2ActionTarget('info/消息', false), { kind: 'href', href: `/v2/login?next=${encodeURIComponent('/v2/messages')}` });
  assert.deepEqual(v2ActionTarget('info/公告', false), { kind: 'href', href: `/v2/login?next=${encodeURIComponent('/v2/messages?tab=notices')}` });
});

test('手机「我的」画面抬高了加进去的那一组的高度(正文是绝对定位,不抬最后几行被裁掉)', () => {
  const css = readFileSync('src/components/v2/pages/me/me.css', 'utf8');
  assert.match(css, /\.w2 #stage \.board\.profile-board\{min-height:max\(calc\(1700px \+ 269px\),/);
  assert.match(readFileSync('src/components/v2/w2.css', 'utf8'), /\.w2 #stage \.board\.profile-board\{min-height:max\(1700px,/, '设计稿的基数变了,上面那条要跟着改');
});

const row = (unread?: number) => renderToStaticMarkup(createElement(PcMenuRow, { id: '58db0', name: '消息', action: 'info/消息', unread }));

test('未读数:有就画在箭头前并念出来,超过 99 写 99+;0 与不给都不画', () => {
  assert.match(row(3), /aria-label="消息，3 条未读"[\s\S]*消息<span class="pc-unread">3<\/span><i><\/i>/);
  assert.match(row(120), /<span class="pc-unread">99\+<\/span>/);
  assert.equal(row(0), row());
  assert.doesNotMatch(row(0), /pc-unread|aria-label/);
  assert.doesNotMatch(sidebar(null), /pc-unread/);
});

test('未读数的来源:与手机首页同一个接口;访客、手机宽度不取;换页重取;只画本人的、只给「消息」那一行', () => {
  assert.match(code('src/components/v2/pages/home/HomePage.tsx'), /void v2Notifications\(\)\.then\(\(r\) => \{ if \(alive\) setUnread\(r\.ok \? r\.data\.unread : 0\); \}\);/, '手机首页的取法变了,对照落空');
  const src = code(FRAME);
  assert.match(src, /if \(username === null\) \{ setSeen\(null\); return; \}\s*if \(!wide\) return;\s*const sync = createV2UnreadSync\(username, v2Notifications, /, '访客或手机宽度也去取了,或换了接口');
  assert.match(src, /\}, \[username, wide, pathname\]\);/, '换页不重取');
  assert.match(src, /return seen !== null && seen\.username === username \? seen\.unread : 0;/, '换了账号还留着上一个人的数');
  assert.match(src, /const unread = useUnread\(pathname\);/);
  assert.match(src, /unread=\{action === 'info\/消息' \? unread : 0\}/);
});

/** 造一次取数:何时回来、回什么由用例定。 */
function pending() {
  const shown: number[] = [];
  let calls = 0;
  let answer: (r: unknown) => void = () => {};
  const sync = createV2UnreadSync('甲', (() => { calls += 1; return new Promise((r) => { answer = r; }); }) as never, (n) => shown.push(n));
  const done = sync.fetch();
  return { sync, shown, calls: () => calls, back: async (r: unknown) => { answer(r); await done; } };
}
const got = (unread: number) => ({ ok: true, data: { unread, items: [] } });

test('标完已读:侧栏直接用带来的数、不再发请求;标记之前发出的取数晚回来盖不掉它', async () => {
  const a = pending();
  a.sync.marked({ username: '甲', unread: 2 });
  await a.back(got(3));
  assert.deepEqual(a.shown, [2], '晚回来的旧数把新数盖掉了');
  a.sync.marked({ username: '甲', unread: 0 });
  assert.deepEqual(a.shown, [2, 0], '同一页标第二次没跟上');
  assert.equal(a.calls(), 1);
  const b = pending();
  await b.back(got(3));
  b.sync.marked({ username: '甲', unread: 2 });
  assert.deepEqual(b.shown, [3, 2]);
});

test('别人的通知不理,也不妨碍自己的取数;换页、退出后才回来的不算;取数失败 = 0', async () => {
  const a = pending();
  a.sync.marked({ username: '乙', unread: 9 });
  await a.back(got(3));
  assert.deepEqual(a.shown, [3]);
  const b = pending();
  b.sync.close();
  await b.back(got(3));
  assert.deepEqual(b.shown, []);
  const c = pending();
  await c.back({ ok: false });
  assert.deepEqual(c.shown, [0]);
});

test('消息页:标记成功后才通知,带本人和接口回的剩余数;失败先返回、不发;事件名两边引同一处', () => {
  const page = code('src/components/v2/pages/messages/MessagesPage.tsx');
  assert.match(page, /if \(!r\.ok\) \{[^\n]*return; \}[\s\S]*?window\.dispatchEvent\(new CustomEvent<V2UnreadDetail>\(V2_UNREAD_EVENT, \{ detail: \{ username: member\.username, unread: r\.data\.unread \} \}\)\);/, '标完已读侧栏的数不变');
  assert.equal((page.match(/dispatchEvent\(/g) ?? []).length, 1);
  assert.match(code(FRAME), /addEventListener\(V2_UNREAD_EVENT, onMarked\)/);
  assert.match(code(FRAME), /removeEventListener\(V2_UNREAD_EVENT, onMarked\)/);
  assert.ok(!page.includes(V2_UNREAD_EVENT), '消息页自己写了一份事件名');
  assert.equal(code(FRAME).split(`'${V2_UNREAD_EVENT}'`).length, 2);
});

test('侧栏按屏高收紧:只动 .pc-side 之内,横幅占掉的高度从侧栏里扣', () => {
  const css = readFileSync('src/components/v2/shell/shell.css', 'utf8');
  assert.match(css, /@media \(max-height:1070px\)\{\s*\.w2 \.pc-side \.pc-menu\{gap:6px;padding:9px\}\s*\.w2 \.pc-side \.pc-menu button\{height:34px\}/);
  assert.match(css, /\.w2 #app\[data-suspended\] \.pc-side\{max-height:calc\(100dvh - 74px\)\}/);
});

test('「实际盈亏」进新版盈亏报表(站内跳转),不再去旧站;另两列地址不变', () => {
  assert.deepEqual(v2ActionTarget('info/盈亏报表', true), { kind: 'href', href: '/v2/report' });
  const html = inShell(createElement(MePage, { name: '丙', joinNote: '第1天', vip: null, profit: { 今日: '0', 近3天: '0', 近7天: '0' } as never }), MEMBER);
  assert.match(html, /data-action="info\/盈亏报表" role="button" tabindex="0"><div class="f343"><p[^>]*>实际盈亏</);
  assert.equal(v2MeLegacyHref('legacy/profit'), null);
  assert.equal(v2MeLegacyHref('legacy/rebate'), '/rebate');
  assert.equal(v2MeLegacyHref('legacy/bonus'), '/bonus');
});
