import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { V2_ENTRIES, V2_SUPPORT_ACTION } from '../src/lib/v2/entries';
import { comingSoonFor } from '../src/lib/v2/comingSoon';
import { v2ActionTarget } from '../src/lib/v2/actions';
import { v2Logout } from '../src/lib/v2/api';
import { playerLogout } from '../src/lib/playerLogout';

// /v2 在线客服(v2-features T03):同一个挂件、同一份参数、同一个调起口;退出先切断客服身份。

const code = (p: string) => readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const SUPPORT = 'src/components/v2/shell/V2Support.tsx';

test('入口:「联系客服」不再弹「暂未开放」、不跳页,交给外壳就地打开', () => {
  assert.equal(comingSoonFor(V2_SUPPORT_ACTION), null);
  assert.equal(V2_ENTRIES.has(V2_SUPPORT_ACTION), false);
  for (const member of [true, false]) assert.deepEqual(v2ActionTarget(V2_SUPPORT_ACTION, member), { kind: 'page' });
  assert.match(code(SUPPORT), /useV2Action\(V2_SUPPORT_ACTION, \(\) => \{\s*if \(support\) \{ openSupport\(\); return; \}/, '外壳没接这个动作,点了没反应');
  for (const f of ['src/components/v2/pages/auth/AuthMobile.tsx', 'src/components/v2/pages/auth/AuthPc.tsx']) assert.ok(code(f).includes(`data-action="${V2_SUPPORT_ACTION}"`), `${f} 没有这个入口`);
});

test('没接客服:说明「本站暂未接入在线客服」,并且不挂挂件', () => {
  const src = code(SUPPORT);
  assert.match(src, /<p>本站暂未接入在线客服<\/p>/);
  assert.match(src, /return support \? <SupportWidget /);
});

test('参数:与旧站根布局同一个函数、按 Host 租户取;换账号重新报身份', () => {
  assert.match(readFileSync('src/app/layout.tsx', 'utf8'), /^\s*const supportParams = supportWidgetParams\(tenant\);/m, '旧站的取法变了 —— 对照落空');
  assert.match(code('src/app/v2/layout.tsx'), /<V2Shell [^>]*support=\{supportWidgetParams\(tenant\)\}/);
  assert.match(code('src/components/v2/shell/V2Shell.tsx'), /<V2Support support=\{support\} \/>/);
  assert.match(code(SUPPORT), /<SupportWidget key=\{member\?\.username \?\? ''\} origin=\{support\.origin\} slug=\{support\.slug\} authed=\{member !== null\} \/>/);
});

test('悬浮球:两种宽度都藏着,/v2 吃的就是这两份样式(根布局引入)', () => {
  const root = readFileSync('src/app/layout.tsx', 'utf8');
  assert.match(root, /^import '\.\/globals\.css';/m);
  assert.match(root, /^import '@\/styles\/pc\/shell\.css';/m, '根布局不再引电脑端样式 —— /v2 宽屏的悬浮球会冒出来');
  assert.match(readFileSync('src/app/globals.css', 'utf8'), /@media \(max-width: 1023\.98px\) \{\s*\.ai-support-bubble \{ display: none !important; \}/);
  assert.match(readFileSync('src/styles/pc/shell.css', 'utf8'), /\.ai-support-bubble \{ display: none !important; \}/);
});

/** 跑一次退出,记下客服切断与登出请求的先后。 */
async function trace(run: () => Promise<unknown>, support: 'ok' | 'throws' | 'absent'): Promise<string[]> {
  const g = globalThis as unknown as { window?: unknown; fetch: typeof fetch };
  const kept = { window: g.window, fetch: g.fetch };
  const log: string[] = [];
  g.window = support === 'absent' ? {} : { AiSupport: { logout: () => { log.push('客服'); if (support === 'throws') throw new Error('x'); } } };
  g.fetch = (async (url: string, init?: RequestInit) => { log.push(`${init?.method} ${url}`); return new Response(JSON.stringify({ ok: true, data: {} })); }) as typeof fetch;
  try { await run(); } finally { g.window = kept.window; g.fetch = kept.fetch; }
  return log;
}

test('退出:先切断客服身份再登出,与旧站的退出逐步相同;客服没加载或抛错都不挡', async () => {
  assert.deepEqual(await trace(v2Logout, 'ok'), ['客服', 'POST /api/auth/logout']);
  for (const s of ['ok', 'throws', 'absent'] as const) assert.deepEqual(await trace(v2Logout, s), await trace(playerLogout, s), s);
});
