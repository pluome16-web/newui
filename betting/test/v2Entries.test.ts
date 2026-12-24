import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { COMING_SOON_TEXT, comingSoonFor } from '../src/lib/v2/comingSoon';
import { V2_ENTRIES, type V2Entry } from '../src/lib/v2/entries';
import { v2ActionTarget, v2DockActive } from '../src/lib/v2/actions';
import { v2LoginHref } from '../src/lib/v2/nextPath';
import { v2GuestDepositHref } from '../src/components/v2/common/shellActions';

// /v2 入口映射表(战役 2026-12-24-v2-features T01):接了真页面的入口去哪、要不要登录,只此一张表。
// 接新入口 = 表里加一行 + 从 comingSoon 删同名 + 下面清单加一行。

const code = (p: string) => readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

// 每个入口各一条,少一行就点名那一个。
for (const [action, href] of [
  ['info/资金明细', '/v2/funds'],
  ['info/盈亏报表', '/v2/report'],
  ['info/投注记录', '/v2/bets'],
  ['info/消息', '/v2/messages'],
  ['info/公告', '/v2/messages?tab=notices'],
  ['info/安全中心', '/v2/security'],
  ['info/VIP特权', '/v2/vip'],
  ['info/代理', '/v2/agency'],
  ['info/钱包管理', '/v2/addresses'],
] as const) {
  test(`入口:${action} 已登录去 ${href},访客去登录、登录后回到 ${href}`, () => {
    assert.deepEqual(v2ActionTarget(action, true), { kind: 'href', href }, `${action} 没接到真页面`);
    assert.deepEqual(v2ActionTarget(action, false), { kind: 'href', href: v2LoginHref(href) }, `${action} 访客没去登录(或登录后不回这一页)`);
    assert.equal(v2DockActive(href.split('?')[0]), 'account', `${href} 底栏没选中「我的」`);
  });
}

test('入口:info/忘记密码 不用登录,谁点都去 /v2/forgot-password;不算「我的」下面的页', () => {
  for (const member of [true, false]) assert.deepEqual(v2ActionTarget('info/忘记密码', member), { kind: 'href', href: '/v2/forgot-password' });
  assert.equal(v2DockActive('/v2/forgot-password'), null);
});

/** 同时在两张表里的动作。 */
const inBoth = (entries: Iterable<string>) => [...entries].filter((a) => comingSoonFor(a) !== null);

test('同一个入口不许同时在「已接入」与「暂未开放」两张表里', () => {
  assert.deepEqual(inBoth(V2_ENTRIES.keys()), [], '接了真页面却没从 comingSoon.ts 删掉');
  assert.deepEqual(inBoth([...V2_ENTRIES.keys(), 'info/提款']), ['info/提款'], '构造同名时没抓到 —— 上一句在空转');
});

test('每个入口的页面都在;需登录的页面自己在服务端判:先开关闸,再登录闸,登录后回本页', () => {
  for (const [action, e] of V2_ENTRIES) {
    const file = `src/app${e.href.split('?')[0]}/page.tsx`;
    assert.ok(existsSync(file), `${action} 指向 ${e.href},但没有 ${file}`);
    if (!e.member) continue;
    const src = code(file);
    const gate = src.indexOf('await requirePlayerUiV2();');
    const login = src.search(/if \(!\(await signedInHere\(\)\)\) redirect\(v2LoginHref\(/);
    assert.ok(gate > 0 && login > gate, `${file} 没有「先开关闸、再登录闸」`);
    assert.ok(src.includes(`v2LoginHref('${e.href}')`), `${file} 登录后不回 ${e.href}`);
  }
});

test('「我的」页手机、宽屏都有这两个入口', () => {
  const me = code('src/components/v2/pages/me/MePage.tsx');
  for (const name of ['资金明细', '盈亏报表']) assert.ok(me.split(`info/${name}`).length > 2 || /info\/\$\{/.test(me), `「我的」页没有两处 info/${name}`);
});

// ── 充值入口(D-765 第 4 项):表装得下不带 info/ 的动作 ─────────────────────────

test('充值没接之前行为照旧:已登录弹「暂未开放」,访客去登录、回到点的那一页', () => {
  for (const a of ['deposit', 'wallet-deposit']) {
    assert.equal(V2_ENTRIES.has(a), false, `${a} 已接入 —— 把这一条换成上面清单里的一行`);
    assert.deepEqual(v2ActionTarget(a, true), { kind: 'comingSoon', title: '充值', text: COMING_SOON_TEXT });
    assert.equal(v2GuestDepositHref(a, false, '/v2/offers'), v2LoginHref('/v2/offers'));
  }
});

test('充值以后只加一行就接上:已登录去那一页,访客登录后也到那一页(不再回原处)', () => {
  const table = V2_ENTRIES as Map<string, V2Entry>;
  for (const a of ['deposit', 'wallet-deposit']) {
    table.set(a, { href: '/v2/deposit', member: true });
    try {
      assert.deepEqual(v2ActionTarget(a, true), { kind: 'href', href: '/v2/deposit' }, `${a} 表里有了却没生效`);
      assert.equal(v2GuestDepositHref(a, false, '/v2/offers'), null, `${a} 访客仍被外壳先截走,到不了表里那一页`);
      assert.deepEqual(v2ActionTarget(a, false), { kind: 'href', href: v2LoginHref('/v2/deposit') });
    } finally {
      table.delete(a);
    }
  }
});
