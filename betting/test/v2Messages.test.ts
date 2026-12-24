import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { senderText, withRead } from '../src/app/(member)/notifications/inboxView';
import { v2Announcements, v2MarkRead } from '../src/lib/v2/api';
import { V2SurfacesProvider } from '../src/components/v2/common/V2Surfaces';
import { MessagesPage } from '../src/components/v2/pages/messages/MessagesPage';

// /v2 消息与公告(v2-features T03)。逐条与旧页相等、标已读后与库里一致由实机比(verify/T03)。

(globalThis as { React?: typeof React }).React = React;
const code = (p: string) => readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const PAGE = 'src/components/v2/pages/messages/MessagesPage.tsx';
const OLD = 'src/app/(member)/notifications/NotificationsClient.tsx';

test('来源:平台发的写「平台」,本站发的写署名;新旧两页都用这一份', () => {
  assert.equal(senderText({ senderType: 'PLATFORM', senderLabel: 'ops@x' }), '平台');
  assert.equal(senderText({ senderType: 'TENANT', senderLabel: '运营小组' }), '运营小组');
  for (const f of [OLD, PAGE]) {
    assert.match(code(f), /senderText\(\w+\)/, `${f} 没用共用的来源口径`);
    assert.doesNotMatch(code(f), /=== 'PLATFORM' \? '平台'/, `${f} 又自己写了一份`);
  }
});

test('标已读:只动点名的几封或全部,不改原数组', () => {
  const list = [{ id: 'a', read: false }, { id: 'b', read: false }];
  assert.deepEqual(withRead(list, ['b']).map((n) => n.read), [false, true]);
  assert.deepEqual(withRead(list, 'all').map((n) => n.read), [true, true]);
  assert.deepEqual(withRead(list, []).map((n) => n.read), [false, false]);
  assert.equal(list[1].read, false);
});

test('接口:标一封发 ids、全部发 all;回来没有未读数按失败算', async () => {
  const original = globalThis.fetch;
  const sent: string[] = [];
  let data: unknown = { unread: 2 };
  globalThis.fetch = (async (url: string, init?: RequestInit) => { sent.push(`${init?.method} ${url} ${init?.body ?? ''}`); return new Response(JSON.stringify({ ok: true, data })); }) as typeof fetch;
  try {
    assert.deepEqual(await v2MarkRead('n1'), { ok: true, data: { unread: 2 } });
    await v2MarkRead('all');
    data = {};
    assert.equal((await v2MarkRead('n1')).ok, false);
    assert.equal((await v2Announcements()).ok, false, '公告不是列表也当成功了 —— 页面会显示「暂无公告」');
  } finally {
    globalThis.fetch = original;
  }
  assert.deepEqual(sent.slice(0, 2), ['POST /api/notifications {"ids":["n1"]}', 'POST /api/notifications {"all":true}']);
  assert.equal(sent[3], 'GET /api/announcements ');
});

const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
const render = (qs: string) => renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never },
  createElement(SearchParamsContext.Provider, { value: new URLSearchParams(qs) },
    createElement(V2SurfacesProvider, { member: { username: 'u', balance: null }, wide: false, children: createElement(MessagesPage) }))));

test('页签由地址定:不带参数在「消息」,?tab=notices 在「公告」,乱值回「消息」;首帧是加载中', () => {
  const on = (qs: string) => /aria-pressed="true">([^<]+)</.exec(render(qs))?.[1];
  assert.equal(on(''), '消息');
  assert.equal(on('tab=notices'), '公告');
  assert.equal(on('tab=xx'), '消息');
  assert.match(render(''), /aria-label="加载中"/);
  assert.doesNotMatch(render(''), /还没有站内信|暂无公告/);
});

test('未登录:各回各的页签(登录后落到点的那一个)', () => {
  const src = code('src/app/v2/messages/page.tsx');
  assert.match(src, /if \(searchParams\.tab === 'notices' && !\(await signedInHere\(\)\)\) redirect\(v2LoginHref\('\/v2\/messages\?tab=notices'\)\);/);
  assert.match(src, /if \(!\(await signedInHere\(\)\)\) redirect\(v2LoginHref\('\/v2\/messages'\)\);/);
});

test('正文是纯文本:照原样换行,新页面里没有任何直接塞 HTML 的写法', () => {
  assert.match(readFileSync('src/components/v2/pages/messages/messages.css', 'utf8'), /\.w2 \.v2s-msg p\{[^}]*white-space:pre-wrap/);
  for (const f of [PAGE, 'src/components/v2/pages/password/ForgotPage.tsx', 'src/components/v2/pages/password/ResetPage.tsx', 'src/components/v2/shell/V2Support.tsx']) {
    assert.doesNotMatch(code(f), /dangerouslySetInnerHTML|innerHTML/, f);
  }
});

test('标已读成功后:未读数用接口回的、作废在途的旧列表答案、再静默重取;公告那一栏没有已读', () => {
  const src = code(PAGE);
  assert.match(src, /seq\.current \+= 1;\s*setUnread\(r\.data\.unread\);\s*setRead\(/, '未读数会被标记之前发出的列表请求改回去');
  assert.match(src, /if \(mine === seq\.current\) setUnread\(/);
  const row = src.slice(src.indexOf('function NoticeRow('));
  assert.ok(row.length > 100 && !/onRead|已读/.test(row));
});

test('连点只发一次:在途标记先于请求立起、请求回来才放下(按钮禁用要等下一次渲染,挡不住同一拍的第二下)', () => {
  assert.match(code(PAGE), /if \(marking\.current\) return;\s*marking\.current = true;[\s\S]*?await v2MarkRead\(what\);\s*marking\.current = false;/);
});
