import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { V2SurfacesProvider } from '../src/components/v2/common/V2Surfaces';
import { V2Subpage } from '../src/components/v2/common/V2Subpage';
import { V2Button, V2Failed, V2Field, V2Filters, V2ListFoot } from '../src/components/v2/common/V2Kit';
import { FundsPage } from '../src/components/v2/pages/funds/FundsPage';
import { BetsPage } from '../src/components/v2/pages/bets/BetsPage';
import { ReportPage } from '../src/components/v2/pages/report/ReportPage';
import { VipPage } from '../src/components/v2/pages/vip/VipPage';
import { AgencyPage } from '../src/components/v2/pages/agency/AgencyPage';

// /v2 二级页框架与统一件(T01)。用法说明:docs/campaigns/2026-12-24-v2-features/v2-subpage-pattern.md。

(globalThis as { React?: typeof React }).React = React;
const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
const render = (el: ReactElement, wide: boolean | null = null) => renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never },
  createElement(V2SurfacesProvider, { member: { username: 'u', balance: '$1.00' }, wide, children: el })));

test('框架:手机有返回、标题、右侧链接(走公共分派)和内容;判定为宽屏后不再渲染手机那份', () => {
  const el = createElement(V2Subpage, { title: '某页', right: { label: '去那边', action: 'info/公告' }, children: createElement('input', { id: 'only-one' }) });
  const html = render(el);
  assert.match(html, /aria-label="返回上一页"/);
  assert.match(html, /<h1>某页<\/h1>/);
  assert.match(html, /data-action="info\/公告">去那边</);
  assert.equal(html.split('id="only-one"').length - 1, 1);
  assert.ok(!render(el, true).includes('only-one'), '宽屏时手机那份还在 —— 表单会出现两套');
});

test('输入框:标签与框关联,密码是密码框,出错标红并读出来', () => {
  const html = render(createElement(V2Field, { label: '密码', type: 'password', name: 'pw', error: '太短', hint: '8 位以上' }));
  const id = /<label for="([^"]+)"/.exec(html)?.[1];
  assert.ok(id && html.includes(`id="${id}"`), '标签没关联输入框');
  assert.match(html, /type="password"/);
  assert.match(html, /aria-invalid="true"/);
  assert.match(html, /role="alert">太短</);
  assert.ok(!html.includes('8 位以上'));
});

test('按钮:提交中禁用', () => {
  assert.match(render(createElement(V2Button, { busy: true }, '提交')), /class="v2s-btn primary"[^>]*disabled=""/);
  assert.doesNotMatch(render(createElement(V2Button, { tone: 'secondary' }, '取消')), /disabled/);
});

test('失败态:原样显示接口那句话并给重试;登录过期给「去登录」', () => {
  const f = (status: number) => render(createElement(V2Failed, { error: { status, message: '请求太频繁' }, onRetry() {} }));
  assert.match(f(429), /请求太频繁[\s\S]*>重试</);
  assert.match(f(401), />去登录</);
  assert.doesNotMatch(f(401), />重试</);
});

test('筛选条与列表底部', () => {
  const html = render(createElement(V2Filters<'a' | 'b'>, { label: '筛', items: [{ v: 'a', l: '甲' }, { v: 'b', l: '乙' }], value: 'b', onChange() {} }));
  assert.match(html, /aria-pressed="false">甲<[\s\S]*aria-pressed="true">乙</);
  const foot = (p: Partial<Parameters<typeof V2ListFoot>[0]['list']>) => render(createElement(V2ListFoot, { list: { more: 'idle', hasMore: true, error: null, total: 45, ...p }, onMore() {} }));
  assert.match(foot({}), />加载更多</);
  assert.match(foot({ more: 'failed', error: { status: 500, message: '坏了' } }), /坏了[\s\S]*>重试</);
  assert.match(foot({ hasMore: false }), /已经到底了 · 共 45 条/);
});

test('样式:字号从 13 起(手机缩放后仍 ≥12px),输入框字号不在这里改(外壳统一渲染 16px)', () => {
  for (const f of ['common/subpage.css', 'pages/funds/funds.css', 'pages/report/report.css', 'pages/bets/bets.css', 'pages/messages/messages.css', 'pages/password/password.css', 'pages/security/security.css', 'pages/vip/claim.css', 'pages/vip/vip.css', 'pages/agency/agency.css', 'pages/addresses/addresses.css']) {
    const css = readFileSync(`src/components/v2/${f}`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const sizes = [...css.matchAll(/font-size:(?:calc\((\d+)\*var\(--u\)\)|(\d+)px)/g)].map((m) => Number(m[1] ?? m[2]));
    assert.ok(sizes.length > 0 && sizes.length === css.split('font-size:').length - 1, `${f} 有认不出的字号写法`);
    assert.ok(Math.min(...sizes) >= 13, `${f} 最小字号 ${Math.min(...sizes)}`);
    for (const m of css.matchAll(/([^{}]*input[^{}]*)\{([^}]*)\}/g)) assert.ok(!m[2].includes('font-size'), `${f} 改了输入框字号:${m[1]}`);
  }
});

test('列表 / 数据页首帧是加载中,不闪空态也不显示 0', () => {
  for (const P of [FundsPage, ReportPage, BetsPage, VipPage, AgencyPage]) {
    const html = render(createElement(P));
    assert.match(html, /aria-label="加载中"/);
    assert.doesNotMatch(html, /还没有任何交易|没有投注记录|\$0/);
  }
});
