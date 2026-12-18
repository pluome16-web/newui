import test from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import { GUARD_OPERATORS, installGuardHarness, runPageComponent, type GuardOperator, type GuardOutcome } from './pageGuardHarness';

/**
 * TW3 · 「我的通知」页的**准入行为断言**(战役「风控与审计整改」G3 走查清单 #13,PO 2026-09-21 裁定方案 A)。
 *
 * ── 为什么要用行为,不是 grep ──────────────────────────────────────────────
 * 本页的核心是**「不要求任何权限键」**:锁号 / 新设备 / 异地 / 两步验证被重置的提醒发给「被锁本人」与
 * 「同租户有 `operators.manage` 的管理员」,后者常常**没有** `notifications.manage`(发站内信 / 公告的权限,
 * 原来收件箱所在页面「消息中心」的准入)。给新页面顺手加上那个键,只有源码形状的守卫**看不出来**
 * (页面里仍然写着 `pageGuard`),而结果是「有提醒、有红点、点进去被弹回」。
 * 所以这里跑**页面自己**的那一行 `pageGuard(…)`(夹具见 `pageGuardHarness.ts`:判定代码是真的,只有请求上下文是替身),
 * 断言结论:**放行 / 弹回到哪**。
 *
 * 为什么测试里没有自己写一遍「这一页该怎么拦」:那样的话改页面不会红 —— 测试拿自己的参数跑,与页面无关。
 * 下面每条都是把**页面文件的默认导出**当函数调用。
 *
 * 为什么注入全局 React:`tsconfig` 是 Next 的 `"jsx": "preserve"`,tsx 走 classic runtime,
 * 而项目源文件从不 `import React`(与 `adminAdmissionBehavior.test.ts` 同一个适配,测试环境问题,不动产品代码)。
 */
(globalThis as unknown as { React: typeof React }).React = React;

const OP = GUARD_OPERATORS;
const TENANT_SUPER = OP['租户超管'];
/** 只有「管理操作员与角色」+「查看审计」、**没有** `notifications.manage`:锁号提醒的另一类收件人(有 operators.manage 的管理员)。 */
const TENANT_OPERATORS_ONLY = OP['租户运营_仅用户与权限和审计'];
/** 一个权限键都没有的租户操作员(被锁的本人可以是任何人)。 */
const TENANT_NO_KEYS: GuardOperator = { id: 'op-nk', tenantId: 'tenant-1', isSuper: false, role: { name: '无权限键', permissions: [] } };
const PLATFORM_SUPER = OP['平台超管'];
const PLATFORM_ROLE = OP['平台普通角色'];

installGuardHarness();

type Page = () => Promise<unknown>;
async function inboxPage(): Promise<Page> {
  return (await import('../src/app/admin/inbox/page')).default as unknown as Page;
}
async function messageCenterPage(): Promise<Page> {
  return (await import('../src/app/admin/notifications/page')).default as unknown as Page;
}
const conclude = (r: GuardOutcome): string => (r.kind === 'redirect' ? r.to.split('?')[0] : r.kind === 'pass' ? 'pass' : `error:${r.message}`);

// ── ① 新页面:租户侧每个操作员都能进(核心),平台侧与未登录被挡 ───────────────────

test('①a 「我的通知」:租户超管放行', async () => {
  const r = await runPageComponent({ page: await inboxPage(), operator: TENANT_SUPER, pathname: '/admin/inbox' });
  assert.equal(conclude(r), 'pass');
});

test('①b **核心**:只有 operators.manage、没有 notifications.manage 的租户运营能进「我的通知」', async () => {
  // 这条就是本单存在的理由:锁号提醒的收件人里有这一类人。页面若被加上 notifications.manage,这里当场红。
  assert.ok(!TENANT_OPERATORS_ONLY.role!.permissions.includes('notifications.manage'), '前置断言:夹具不该有 notifications.manage');
  assert.ok(TENANT_OPERATORS_ONLY.role!.permissions.includes('operators.manage'), '前置断言:夹具该有 operators.manage');
  const r = await runPageComponent({ page: await inboxPage(), operator: TENANT_OPERATORS_ONLY, pathname: '/admin/inbox' });
  assert.equal(conclude(r), 'pass',
    '只有 operators.manage、没有 notifications.manage 的租户运营被挡在「我的通知」外面 —— 有红点、点进去被弹回,锁号提醒对他们仍然看不到');
});

test('①c 一个权限键都没有的租户操作员也能进「我的通知」(每个人有自己的收件箱)', async () => {
  const r = await runPageComponent({ page: await inboxPage(), operator: TENANT_NO_KEYS, pathname: '/admin/inbox' });
  assert.equal(conclude(r), 'pass', '没有任何权限键的租户操作员进不了自己的收件箱 —— 页面被加上了权限键');
});

test('①d 平台超管被弹回平台首页(平台操作员没有收件箱)', async () => {
  const r = await runPageComponent({ page: await inboxPage(), operator: PLATFORM_SUPER, pathname: '/admin/inbox' });
  assert.equal(conclude(r), '/platform',
    '平台超管进了租户侧的「我的通知」—— 页面丢了 side: tenant(平台没有收件箱,进去只会看到一个永远空的页面)');
});

test('①e 平台普通角色同样被弹回平台首页', async () => {
  const r = await runPageComponent({ page: await inboxPage(), operator: PLATFORM_ROLE, pathname: '/admin/inbox' });
  assert.equal(conclude(r), '/platform');
});

test('①f 未登录被送去租户登录页', async () => {
  const r = await runPageComponent({ page: await inboxPage(), operator: null, pathname: '/admin/inbox' });
  assert.equal(conclude(r), '/admin/login');
});

// ── ② 消息中心:发站内信 / 公告的准入**一个字没变** ─────────────────────────────────

test('②a 消息中心仍要 notifications.manage:只有 operators.manage 的租户运营被挡(本单只搬走收件箱,不放松发信权限)', async () => {
  const r = await runPageComponent({ page: await messageCenterPage(), operator: TENANT_OPERATORS_ONLY, pathname: '/admin/notifications' });
  assert.equal(r.kind, 'redirect', '消息中心被放松了 —— 没有 notifications.manage 的人进得去发信页');
  assert.equal(conclude(r), '/admin');
});

test('②b 消息中心:租户超管放行;平台超管被弹回', async () => {
  assert.equal(conclude(await runPageComponent({ page: await messageCenterPage(), operator: TENANT_SUPER, pathname: '/admin/notifications' })), 'pass');
  assert.equal(conclude(await runPageComponent({ page: await messageCenterPage(), operator: PLATFORM_SUPER, pathname: '/admin/notifications' })), '/platform');
});
