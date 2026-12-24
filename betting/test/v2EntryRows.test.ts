import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { V2SurfacesProvider, type V2Member } from '../src/components/v2/common/V2Surfaces';
import { V2BrandProvider } from '../src/components/v2/common/V2Brand';
import PcFrame, { PcMenuRow } from '../src/components/v2/shell/PcFrame';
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

test('未读数的来源:与手机首页同一个接口、失败同样算 0;访客不取不画;换页重取;只给「消息」那一行', () => {
  const take = /void v2Notifications\(\)\.then\(\(r\) => \{ if \(alive\) setUnread\(r\.ok \? r\.data\.unread : 0\); \}\);/;
  assert.match(code('src/components/v2/pages/home/HomePage.tsx'), take, '手机首页的取法变了,对照落空');
  const src = code(FRAME);
  assert.match(src, take);
  assert.match(src, /if \(username === null\) \{ setUnread\(0\); return; \}\s*if \(!wide\) return;/, '访客或手机宽度也去取了');
  assert.match(src, /\}, \[username, wide, pathname\]\);\s*return username === null \? 0 : unread;/, '换页不重取,标完已读回来仍是旧数');
  assert.match(src, /const unread = useUnread\(pathname\);/);
  assert.match(src, /unread=\{action === 'info\/消息' \? unread : 0\}/);
});

test('「实际盈亏」进新版盈亏报表(站内跳转),不再去旧站;另两列地址不变', () => {
  assert.deepEqual(v2ActionTarget('info/盈亏报表', true), { kind: 'href', href: '/v2/report' });
  const html = inShell(createElement(MePage, { name: '丙', joinNote: '第1天', vip: null, profit: { 今日: '0', 近3天: '0', 近7天: '0' } as never }), MEMBER);
  assert.match(html, /data-action="info\/盈亏报表" role="button" tabindex="0"><div class="f343"><p[^>]*>实际盈亏</);
  assert.equal(v2MeLegacyHref('legacy/profit'), null);
  assert.equal(v2MeLegacyHref('legacy/rebate'), '/rebate');
  assert.equal(v2MeLegacyHref('legacy/bonus'), '/bonus');
});
