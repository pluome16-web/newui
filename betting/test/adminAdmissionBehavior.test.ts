import test from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { accessVerdict } from '../src/lib/adminSides';
import { asOperator, GUARD_OPERATORS, loadHomePages, runPageGuard, type GuardOperator } from './pageGuardHarness';

/**
 * TW2 · **准入判定的行为断言**(战役「风控与审计整改」G3 走查清单 #39 #40 #48)。
 *
 * ── 这份文件为什么存在 ──────────────────────────────────────────────────────
 * 本单的约束是「**准入判定本身一个字不改**,只改被挡之后落在哪、说什么」。这句话不能靠「我没动那几行」来保证,
 * 要靠**行为**:喂真实形状的操作员(平台超管 / 平台普通角色 / 租户超管 / 只有「用户与权限 + 审计」的租户运营)
 * 与一批页面,断言 `accessVerdict` 与**真的 `pageGuard`**(夹具 `pageGuardHarness.ts`,判定代码不是替身)的结论:
 * **放行还是弹回、弹回到哪一侧的首页**。这张表在改前用同一套夹具打印过(`verify/tw2/admission-before.txt`),
 * 下面的期望值就是从那份逐行抄来的;改后再打印比对,弹回地址的**路径部分**逐行相同,差别只有新增的查询参数。
 *
 * 此前 `pageGuard` 一条行为断言都没有(`adminSides` 系列只钉「每页写了 side」这种源码形状):
 * 把权限那一行 `redirect` 删掉,「页面里仍写着 pageGuard」照样为真 —— 下面 ①b 就是补这个洞。
 *
 * ── 为什么首页的渲染层也在这里钉 ─────────────────────────────────────────────
 * 「没有『查看概览』权限的人不抛错、渲染说明」与「有权限的人仍渲染原概览」是**两个方向**:
 * 只钉前一个,把判定改成恒真(永远显示说明页)也能过。所以两侧首页各四条:
 * (有 / 无 权限)× (有 / 无 弹回参数)。
 *
 * 为什么注入全局 React:`tsconfig` 是 Next 的 `"jsx": "preserve"`,tsx 走 classic runtime,
 * 而项目源文件从不 `import React`(与 `lotteryExposureHeat.test.ts` 同一个适配,测试环境问题,不动产品代码)。
 *
 * 为什么组件身份比较不是纯引用相等(`sameComponent`,下方 ③ 节):`homes()` 里 `loadHomePages()` 与本文件直接
 * `import(...)` 是两条不同的调用链首次动态加载「同一个文件」,Linux 上 `tsx` 的 ESM loader 在这种场景下实测会
 * 产出两份不同的模块实例(内容、`.name` 都相同,函数引用不相等),macOS 上不触发,本地一直绿、CI(Linux)上才红。
 * 兜底按 `.name` 比对是从「产品代码渲染错了组件」这个真问题里,单独剥离出「测试环境的模块身份不稳定」这个假问题。
 */
(globalThis as unknown as { React: typeof React }).React = React;

const OP = GUARD_OPERATORS;
const PS = OP['平台超管'];
const PR = OP['平台普通角色'];
const TS = OP['租户超管'];
const TO = OP['租户运营_仅用户与权限和审计'];

type Guard = { key?: string; opts?: { tenantOnly?: boolean; side?: 'platform' | 'tenant' } };
/** 结论:'pass' | 弹回到哪一侧的首页(路径部分)。 */
type Expect = 'pass' | '/admin' | '/platform' | '/admin/login' | '/platform/login';

async function conclusion(operator: GuardOperator | null, pathname: string, g: Guard): Promise<{ text: string; query: string }> {
  const r = await runPageGuard({ operator, pathname, key: g.key, opts: g.opts });
  if (r.kind === 'pass') return { text: 'pass', query: '' };
  if (r.kind === 'redirect') { const [p, q] = r.to.split('?'); return { text: p, query: q ?? '' }; }
  return { text: `error:${r.message}`, query: '' };
}

// ── ① pageGuard:操作员 × 页面 → 结论(从改前打印的表逐行抄来)──────────────────

const PAGES: { label: string; pathname: string; guard: Guard; expect: Record<string, Expect> }[] = [
  { label: '风控策略页(settings.manage · tenantOnly)', pathname: '/admin/risk-policy', guard: { key: 'settings.manage', opts: { tenantOnly: true } },
    expect: { 未登录: '/admin/login', 平台超管: '/platform', 平台普通角色: '/platform', 租户超管: 'pass', 租户运营_仅用户与权限和审计: '/admin' } },
  { label: '租户操作员页(operators.manage · side=tenant)', pathname: '/admin/operators', guard: { key: 'operators.manage', opts: { side: 'tenant' } },
    expect: { 未登录: '/admin/login', 平台超管: '/platform', 平台普通角色: '/platform', 租户超管: 'pass', 租户运营_仅用户与权限和审计: 'pass' } },
  { label: '租户审计页(audit.view · side=tenant)', pathname: '/admin/audit', guard: { key: 'audit.view', opts: { side: 'tenant' } },
    expect: { 未登录: '/admin/login', 平台超管: '/platform', 平台普通角色: '/platform', 租户超管: 'pass', 租户运营_仅用户与权限和审计: 'pass' } },
  { label: '审批待办页(无权限键 · side=tenant)', pathname: '/admin/approvals', guard: { opts: { side: 'tenant' } },
    expect: { 未登录: '/admin/login', 平台超管: '/platform', 平台普通角色: '/platform', 租户超管: 'pass', 租户运营_仅用户与权限和审计: 'pass' } },
  { label: '平台操作员页(operators.manage · side=platform)', pathname: '/platform/operators', guard: { key: 'operators.manage', opts: { side: 'platform' } },
    expect: { 未登录: '/platform/login', 平台超管: 'pass', 平台普通角色: '/platform', 租户超管: '/admin', 租户运营_仅用户与权限和审计: '/admin' } },
  { label: '平台租户页(tenants.manage · 未声明 side)', pathname: '/platform/tenants', guard: { key: 'tenants.manage' },
    expect: { 未登录: '/admin/login', 平台超管: 'pass', 平台普通角色: '/platform', 租户超管: '/admin', 租户运营_仅用户与权限和审计: '/admin' } },
  { label: '平台审计页(audit.view · side=platform)', pathname: '/platform/audit', guard: { key: 'audit.view', opts: { side: 'platform' } },
    expect: { 未登录: '/platform/login', 平台超管: 'pass', 平台普通角色: 'pass', 租户超管: '/admin', 租户运营_仅用户与权限和审计: '/admin' } },
];

for (const page of PAGES) {
  for (const who of ['未登录', ...Object.keys(OP)]) {
    test(`①a pageGuard 结论不变:${page.label} × ${who} → ${page.expect[who]}`, async () => {
      const got = await conclusion(who === '未登录' ? null : OP[who], page.pathname, page.guard);
      assert.equal(got.text, page.expect[who], `准入结论变了:${page.label} × ${who}`);
    });
  }
}

test('①b 没权限仍被挡,且弹回时带了原因:租户运营(无 settings.manage)进风控策略页 → /admin?why=permission&denied=…', async () => {
  const r = await runPageGuard({ operator: TO, pathname: '/admin/risk-policy', key: 'settings.manage', opts: { tenantOnly: true } });
  // 「不放行」是这条的核心:结论必须是弹回,不是 pass(把权限那一行 redirect 拿掉会当场红在这里)
  assert.equal(r.kind, 'redirect', '没有 settings.manage 的人被放进了风控策略页 —— 准入被放松了');
  const to = (r as { to: string }).to;
  const [path, query] = to.split('?');
  assert.equal(path, '/admin');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(query)), { why: 'permission', denied: '/admin/risk-policy' });
});

test('①c 带原因只发生在「权限不够」这一支:未登录 / 走错侧的弹回地址上没有任何查询参数', async () => {
  // 未登录
  assert.deepEqual(await conclusion(null, '/admin/risk-policy', PAGES[0].guard), { text: '/admin/login', query: '' });
  // pageGuard 自己的走错侧支(平台超管进声明了 side=tenant 的页):上一层 layout 先挡,这里是纵深防御,不带参数
  assert.deepEqual(await conclusion(PS, '/admin/risk-policy', PAGES[0].guard), { text: '/platform', query: '' });
  assert.deepEqual(await conclusion(TS, '/platform/audit', PAGES[6].guard), { text: '/admin', query: '' });
});

test('①d 被拒地址不在菜单登记表里时,只带 why(不把任意路径写进地址)', async () => {
  const r = await runPageGuard({ operator: TO, pathname: '/admin/<script>', key: 'settings.manage', opts: { side: 'tenant' } });
  assert.equal(r.kind, 'redirect');
  assert.equal((r as { to: string }).to, '/admin?why=permission');
});

test('①e 放行的人不带任何参数(pageGuard 返回操作员本人,不是弹回)', async () => {
  for (const [who, op, path, g] of [
    ['租户超管', TS, '/admin/risk-policy', PAGES[0].guard],
    ['租户运营', TO, '/admin/operators', PAGES[1].guard],
    ['平台超管', PS, '/platform/audit', PAGES[6].guard],
  ] as const) {
    const r = await runPageGuard({ operator: op, pathname: path, key: g.key, opts: g.opts });
    assert.equal(r.kind, 'pass', `${who} 被挡了`);
  }
});

// ── ② accessVerdict:操作员 × 地址 → 结论(纯函数;与改前逐行相同)────────────────

test('②a accessVerdict 结论不变:身份 × 地址', () => {
  const sides = { 未登录: undefined, 平台: null, 租户: 'tenant-1' } as const;
  const table: [keyof typeof sides, string, string][] = [
    ['未登录', '/admin', 'unauthenticated → /admin/login'], ['未登录', '/platform/tenants', 'unauthenticated → /platform/login'],
    ['平台', '/admin/risk-policy', 'wrong-side → /platform'], ['平台', '/admin', 'wrong-side → /platform'],
    ['平台', '/platform', 'ok'], ['平台', '/platform/tenants', 'ok'],
    ['租户', '/platform', 'wrong-side → /admin'], ['租户', '/platform/audit', 'wrong-side → /admin'],
    ['租户', '/admin', 'ok'], ['租户', '/admin/users', 'ok'], ['租户', '/games', 'ok'], ['平台', '/api/x', 'ok'],
  ];
  for (const [who, path, want] of table) {
    const v = accessVerdict({ pathname: path, operatorTenantId: sides[who] });
    const got = v.ok ? 'ok' : `${v.reason} → ${v.redirectTo}`;
    assert.equal(got, want, `${who} × ${path}`);
  }
});

// ── ③ 两侧首页:渲染层的两个方向 ────────────────────────────────────────────

/** 递归收集元素树里所有元素的 `type`(不调用函数组件,只看这一页返回了什么)。 */
function typesIn(node: React.ReactNode, out: unknown[] = []): unknown[] {
  if (Array.isArray(node)) { node.forEach((n) => typesIn(n, out)); return out; }
  if (React.isValidElement(node)) {
    out.push(node.type);
    typesIn((node.props as { children?: React.ReactNode }).children, out);
  }
  return out;
}

function findProp<T>(node: React.ReactNode, type: unknown, prop: string): T | undefined {
  if (Array.isArray(node)) { for (const n of node) { const r = findProp<T>(n, type, prop); if (r !== undefined) return r; } return undefined; }
  if (!React.isValidElement(node)) return undefined;
  if (sameComponent(node.type, type)) return (node.props as Record<string, T>)[prop];
  return findProp<T>((node.props as { children?: React.ReactNode }).children, type, prop);
}
/** 组件身份比较:优先引用相等;Linux 下的双模块实例问题(见文件头注释)兜底按 `.name` 比对。 */
function sameComponent(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  return typeof a === 'function' && typeof b === 'function' && !!a.name && a.name === b.name;
}
/** `types.includes(comp)` 的替代:同样按 `sameComponent` 判定「是不是那个组件」。 */
function hasComponent(types: unknown[], comp: unknown): boolean {
  return types.some((t) => sameComponent(t, comp));
}

async function homes() {
  const pages = await loadHomePages();
  const { HomeNoAccess } = await import('../src/app/admin/HomeNoAccess');
  const { DeniedNoticeBar } = await import('../src/app/admin/DeniedNoticeBar');
  const { DashboardView } = await import('../src/app/admin/DashboardView');
  return { ...pages, HomeNoAccess, DeniedNoticeBar, DashboardView };
}

for (const [side, who, operator, home] of [
  ['tenant', '租户运营(无 dashboard.view)', TO, 'tenantHome'],
  ['platform', '平台普通角色(无 dashboard.view)', PR, 'platformHome'],
] as const) {
  test(`③a ${side} 首页:${who} → **不抛错**、渲染说明页,不渲染概览`, async () => {
    const h = await homes();
    asOperator(operator, side === 'tenant' ? '/admin' : '/platform');
    const el = await h[home]({}); // 改前这里 throw new Error('FORBIDDEN')
    const types = typesIn(el);
    assert.ok(hasComponent(types, h.HomeNoAccess), '没有渲染说明页');
    assert.ok(!hasComponent(types, h.DashboardView), '没有权限的人看到了概览');
    assert.ok(!hasComponent(types, h.DeniedNoticeBar), '没有弹回参数时不该有提示条');
    // 说明页的落点 = 他自己能用的第一个菜单项(不跨侧)
    const landing = findProp<{ path: string; label: string } | null>(el, h.HomeNoAccess, 'landing');
    assert.ok(landing && landing.path.startsWith(side === 'tenant' ? '/admin/' : '/platform/'), JSON.stringify(landing));
    // 真渲染一遍:说明里有缺的权限名,按钮指向该落点
    const html = renderToStaticMarkup(el);
    assert.ok(html.includes('查看概览'), '说明里没写缺的权限名');
    assert.ok(html.includes(`href="${landing!.path}"`), '按钮没指向落点');
    assert.ok(html.includes(landing!.label));
  });
}

for (const [side, who, operator, home] of [
  ['tenant', '租户超管', TS, 'tenantHome'],
  ['platform', '平台超管', PS, 'platformHome'],
] as const) {
  test(`③b ${side} 首页:${who}(有 dashboard.view)→ 仍渲染原概览,**不是**恒显示说明页`, async () => {
    const h = await homes();
    asOperator(operator, side === 'tenant' ? '/admin' : '/platform');
    const el = await h[home]({});
    const types = typesIn(el);
    assert.ok(hasComponent(types, h.DashboardView), '有权限的人没看到概览');
    assert.ok(!hasComponent(types, h.HomeNoAccess), '有权限的人被显示了「没有权限」的说明页');
    assert.ok(!hasComponent(types, h.DeniedNoticeBar), '没有弹回参数时不该有提示条');
  });
}

test('③c 被弹回后的首页:有参数才渲染提示条,提示条的话来自登记表;有权限的操作员也照样带提示(不影响概览)', async () => {
  const h = await homes();
  asOperator(TO, '/admin');
  const denied = await h.tenantHome({ searchParams: { why: 'permission', denied: '/admin/risk-policy' } });
  assert.ok(hasComponent(typesIn(denied), h.DeniedNoticeBar));
  const text = findProp<string>(denied, h.DeniedNoticeBar, 'text');
  assert.ok(text && text.includes('「风控策略」') && text.includes('管理租户设置/忠诚度'), String(text));
  // 伪造参数:不出原文
  const forged = await h.tenantHome({ searchParams: { why: 'permission', denied: '<script>alert(1)</script>' } });
  const forgedText = findProp<string>(forged, h.DeniedNoticeBar, 'text');
  assert.equal(forgedText, '你没有权限打开那个页面,请联系管理员开通。');
  assert.ok(!renderToStaticMarkup(forged).includes('<script>alert'), '伪造的参数被渲染进了页面');

  asOperator(TS, '/admin');
  const withNotice = await h.tenantHome({ searchParams: { why: 'permission', denied: '/admin/risk-policy' } });
  const withNoticeTypes = typesIn(withNotice);
  assert.ok(hasComponent(withNoticeTypes, h.DeniedNoticeBar) && hasComponent(withNoticeTypes, h.DashboardView), '有权限的人带参数进首页:提示条与概览应同时在');

  // 走错门:平台账号 → 固定话术
  asOperator(PS, '/platform');
  const side = await h.platformHome({ searchParams: { why: 'side' } });
  assert.equal(findProp<string>(side, h.DeniedNoticeBar, 'text'), '这个页面属于租户后台,平台账号不能打开,已回到平台首页。');
});

test('③d 一个可见菜单项都没有的账号:说明页只剩说明与「联系管理员」,没有按钮', async () => {
  const { HomeNoAccess } = await import('../src/app/admin/HomeNoAccess');
  const html = renderToStaticMarkup(React.createElement(HomeNoAccess, { permissionName: '查看概览', landing: null }));
  assert.ok(html.includes('联系管理员'), '没有指路的话');
  assert.ok(!html.includes('<a '), '没有落点时不该有按钮');
});
