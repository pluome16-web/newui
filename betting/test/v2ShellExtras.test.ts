import test from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { createV2BalanceSync } from '../src/lib/v2/balanceSync';
import { repoFiles } from './scanFiles';

// /v2 外壳补齐旧布局提供的三样(T01 增补,D-765):站点时区 · 余额变化 · 停用横幅。(第四样「充值入口」在 v2Entries.test.ts。)

(globalThis as { React?: typeof React }).React = React;
// 外壳组件直接引样式文件,node 里当空模块。
(Module as unknown as { _extensions: Record<string, () => void> })._extensions['.css'] = () => {};

const code = (p: string) => readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const OLD = 'src/app/layout.tsx';
const NEW = 'src/app/v2/layout.tsx';

// ── 1. 站点时区 ─────────────────────────────────────────────────────────────

test('时区:/v2 布局包了 SiteTimeProvider,取值与旧站根布局同一写法', () => {
  const pick = (p: string) => /<SiteTimeProvider tzOffsetMin=\{([^}]+)\}>/.exec(code(p))?.[1];
  assert.ok(pick(OLD), '旧站根布局的写法变了 —— 对照落空');
  assert.equal(pick(NEW), pick(OLD), '/v2 布局没包站点时区(会静默按 UTC+8 显示),或取值与旧站不同');
  assert.match(code(NEW), /const tenant = await resolveTenant\(\);\s+return \(\s*<SiteTimeProvider/, '时区不是按 Host 租户取');
});

test('时区:资金明细经 useSiteTime 显示时间,不用浏览器时区', () => {
  const src = code('src/components/v2/pages/funds/FundsPage.tsx');
  assert.match(src, /<time>\{t\.dateTime\(h\.createdAt\)\}<\/time>/);
  for (const f of repoFiles(/^src\/components\/v2\/(?:common|pages\/(?:funds|report))\/.*\.tsx?$/)) {
    assert.doesNotMatch(code(f), /toLocale(?:Date|Time)?String|getHours\(|getDate\(/, `${f} 按浏览器时区显示时间`);
  }
});

// ── 2. 余额变化 ─────────────────────────────────────────────────────────────

const tick = (ms = 15) => new Promise((f) => setTimeout(f, ms));
function sync(reads: Array<string | null>, shown = '$1.00') {
  const s = { shown, reads: 0, changes: [] as string[] };
  const hold: Array<() => void> = [];
  const b = createV2BalanceSync({
    delayMs: 1,
    read: () => new Promise((done) => { const v = reads[s.reads++] ?? null; hold.push(() => done(v)); }),
    shown: () => s.shown,
    onChange: (v) => { s.shown = v; s.changes.push(v); },
  });
  return { b, s, release: async () => { hold.shift()?.(); await tick(); } };
}

test('余额:连发多次只取一次、只更新一次', async () => {
  const { b, s, release } = sync(['$2.00', '$2.00']);
  for (let i = 0; i < 5; i++) b.signal();
  await tick(); await release();
  assert.equal(s.reads, 1, '连发没并成一轮');
  assert.deepEqual(s.changes, ['$2.00']);
});

test('余额:取数途中又变了 → 回来后只补一轮,拿到最新的', async () => {
  const { b, s, release } = sync(['$2.00', '$3.00']);
  b.signal(); await tick();
  b.signal(); b.signal();
  await release(); await release();
  assert.equal(s.reads, 2);
  assert.deepEqual(s.changes, ['$2.00', '$3.00']);
});

test('余额:没变、取失败都不重渲;页面走了不再更新', async () => {
  const same = sync(['$1.00', null]);
  same.b.signal(); await tick(); await same.release();
  same.b.signal(); await tick(); await same.release();
  assert.equal(same.s.reads, 2, '一次失败 / 没变之后不再响应');
  assert.deepEqual(same.s.changes, []);
  const gone = sync(['$9.00']);
  gone.b.signal(); await tick(); gone.b.close(); await gone.release();
  assert.deepEqual(gone.s.changes, []);
});

test('余额接线:全 /v2 只有外壳一处监听 wallet:changed,变了更新外壳余额并整页重渲', () => {
  const files = repoFiles(/^src\/(?:components\/v2|app\/v2|lib\/v2)\/.*\.tsx?$/);
  const listeners = files.filter((f) => /addEventListener\((?:V2_BALANCE_EVENT|['"]wallet:changed)/.test(code(f)));
  assert.deepEqual(listeners, ['src/components/v2/shell/useV2LiveBalance.ts']);
  const hook = code(listeners[0]);
  assert.match(hook, /onChange: \(balance\) => \{\s*setLive\([^;]+\);\s*router\.refresh\(\);/);
  const shell = code('src/components/v2/shell/V2Shell.tsx');
  assert.match(shell, /const member = useV2LiveBalance\(serverMember\);/, '外壳没接余额监听');
  assert.match(shell, /<V2SurfacesProvider member=\{member\}/, '外壳给页面的不是更新后的余额');
});

// ── 3. 停用横幅 ─────────────────────────────────────────────────────────────

const BANNER = '本站已停止运营:游戏与充值已关闭,您的余额可正常提现(钱包 → 提现)。';

test('停用横幅:同一判定、同一句话;停用才画,正常租户一个字不出', async () => {
  assert.ok(code(OLD).includes("tenant?.status === 'SUSPENDED'") && code(OLD).includes(BANNER), '旧站的判定或文案变了 —— 两边要一起改');
  assert.match(code(NEW), /<V2Shell [^>]*suspended=\{tenant\?\.status === 'SUSPENDED'\}/, '/v2 的判定与旧站不同');
  const V2Shell = (await import('../src/components/v2/shell/V2Shell')).default;
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const html = (suspended: boolean) => renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never },
    createElement(V2Shell, { member: null, brand: { name: '己站', wide: null, mark: null }, suspended })));
  assert.match(html(true), new RegExp(`<div role="alert" class="w2-suspended">${BANNER.replace(/[()]/g, '\\$&')}</div>`));
  assert.ok(!html(false).includes('w2-suspended') && !html(false).includes('停止运营'));
});
