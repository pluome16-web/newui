import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { comingSoonFor } from '../src/lib/v2/comingSoon';
import { V2_ENTRIES } from '../src/lib/v2/entries';
import { v2ActionTarget, v2DockActive } from '../src/lib/v2/actions';
import { v2LoginHref } from '../src/lib/v2/nextPath';
import { repoFiles } from './scanFiles';

// /v2 入口映射表(战役 2026-12-24-v2-features T01):接了真页面的入口去哪、要不要登录,只此一张表。
// 接新入口 = 表里加一行 + 从 comingSoon 删同名 + 下面清单加一行。

const code = (p: string) => readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

// 每个入口各一条,少一行就点名那一个。
for (const [action, href, dock = 'account'] of [
  ['info/资金明细', '/v2/funds'],
  ['info/盈亏报表', '/v2/report'],
  ['info/投注记录', '/v2/bets'],
  ['info/消息', '/v2/messages'],
  ['info/公告', '/v2/messages?tab=notices'],
  ['info/安全中心', '/v2/security'],
  ['info/VIP特权', '/v2/vip'],
  ['info/代理', '/v2/agency'],
  ['info/钱包管理', '/v2/addresses'],
  ['info/提款', '/v2/withdraw'],
  ['deposit', '/v2/deposit', 'deposit'],
  ['wallet-deposit', '/v2/deposit', 'deposit'],
] as const) {
  test(`入口:${action} 已登录去 ${href},访客去登录、登录后回到 ${href}`, () => {
    assert.deepEqual(v2ActionTarget(action, true), { kind: 'href', href }, `${action} 没接到真页面`);
    assert.deepEqual(v2ActionTarget(action, false), { kind: 'href', href: v2LoginHref(href) }, `${action} 访客没去登录(或登录后不回这一页)`);
    assert.equal(v2DockActive(href.split('?')[0]), dock, `${href} 底栏没选中「${dock === 'account' ? '我的' : '充值'}」`);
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
  assert.deepEqual(inBoth([...V2_ENTRIES.keys(), 'info/转账']), ['info/转账'], '构造同名时没抓到 —— 上一句在空转');
});

test('每个入口的页面都在;需登录的页面自己在服务端判:先开关闸,再登录闸,登录后回本页', () => {
  for (const [action, e] of V2_ENTRIES) {
    const file = `src/app${e.href.split('?')[0]}/page.tsx`;
    assert.ok(existsSync(file), `${action} 指向 ${e.href},但没有 ${file}`);
    if (!e.member) continue;
    const src = code(file);
    const gate = src.indexOf('await requirePlayerUiV2();');
    const login = src.search(/if \(!\(await signedIn(?:Here|EvenIfSuspended)\(\)\)\) redirect\(v2LoginHref\(/);
    assert.ok(gate > 0 && login > gate, `${file} 没有「先开关闸、再登录闸」`);
    assert.ok(src.includes(`v2LoginHref('${e.href}')`), `${file} 登录后不回 ${e.href}`);
  }
});

test('「我的」页手机、宽屏都有这两个入口', () => {
  const me = code('src/components/v2/pages/me/MePage.tsx');
  for (const name of ['资金明细', '盈亏报表']) assert.ok(me.split(`info/${name}`).length > 2 || /info\/\$\{/.test(me), `「我的」页没有两处 info/${name}`);
});

// ── 充值入口(D-765 第 4 项 · T07 接上)─────────────────────────────────────────
// 勘误(T07):原两条「没接之前照旧」「以后只加一行就接上」随充值页做好作废,换成上面清单里的两行(原文就写着这么换)。

test('全站的充值按钮都只写这两个动作,不自己拼地址、不去旧站', () => {
  const files = repoFiles(/^src\/(components|app|lib)\/v2\/.*\.tsx?$/).filter((f) => !/pages\/deposit\/|app\/v2\/deposit\/|lib\/v2\/(entries|actions|api)\.ts/.test(f));
  assert.ok(files.length > 60, `扫描面塌了(${files.length} 个文件)`);
  const hard = files.filter((f) => /\/(v2|wallet)\/deposit\b/.test(code(f)));
  assert.deepEqual(hard, [], '这些文件自己写了充值页地址(要写 data-action="deposit" / "wallet-deposit")');
  // 按钮在的地方逐个点名:底栏 · 宽屏顶栏 · 资金明细空态 · 「我的」手机与宽屏 · 首页用户卡
  for (const [f, re, n] of [
    ['src/components/v2/common/Dock.tsx', /action: 'deposit'/g, 1],
    ['src/components/v2/shell/PcFrame.tsx', /'deposit'|"deposit"/g, 1],
    ['src/components/v2/pages/funds/FundsPage.tsx', /data-action="wallet-deposit"/g, 1],
    ['src/components/v2/pages/me/MePage.tsx', /wallet-deposit/g, 2],
    ['src/components/v2/pages/home/HomeMobile.tsx', /'deposit'|"deposit"/g, 1],
  ] as const) assert.equal(code(f).match(re)?.length ?? 0, n, `${f} 的充值按钮数变了`);
});

test('充值页「充值记录」、提款页「提款记录」各进资金明细的那个分类;访客直接打开那个地址,登录后仍回那个分类', () => {
  assert.match(code('src/components/v2/pages/deposit/DepositPage.tsx'), /useV2Action\(RECORDS\.action, \(\) => router\.push\(`\$\{V2_HOME\}\/funds\?type=deposit`\)\)/);
  const wd = code('src/components/v2/pages/withdraw/WithdrawPage.tsx');
  assert.match(wd, /useV2Action\(RECORDS\.action, \(\) => router\.push\(`\$\{V2_HOME\}\/funds\?type=withdraw`\)\)/);
  assert.match(wd, /<V2Subpage title="提款" right=\{RECORDS\}>/);
  const page = code('src/app/v2/funds/page.tsx');
  assert.match(page, /const deposits = searchParams\.type === 'deposit';/, '分类只许认固定值,不许把地址里的字串直接传下去');
  assert.match(page, /const withdrawals = searchParams\.type === 'withdraw';/, '同上');
  assert.match(page, /redirect\(v2LoginHref\('\/v2\/funds\?type=deposit'\)\)/);
  assert.match(page, /redirect\(v2LoginHref\('\/v2\/funds\?type=withdraw'\)\)/);
  assert.match(page, /<FundsPage initialType=\{deposits \? 'deposit' : withdrawals \? 'withdraw' : ''\} \/>/, '两个固定值之外一律当「全部」');
});
