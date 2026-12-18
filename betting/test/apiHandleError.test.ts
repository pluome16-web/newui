/**
 * `handleError` 必须把 Next 的内部控制流信号原样抛回,而不是当成「未预期异常」打日志 + 500。
 * 背景与判据见 `src/lib/api.ts` 的 `isNextControlFlow`。
 *
 * 这里喂的都是**真的** Next 错误:在静态生成上下文里真调 `cookies()` / `headers()`,
 * 真调 `redirect()` / `notFound()` —— 与 `next build` 日志里那些行是同一个构造器、同一条路径。
 * **不许**改成手拼 `{ digest: 'DYNAMIC_SERVER_USAGE' }`:那样守的是「我记得的 digest」,
 * Next 升级改了形状时实现与守卫一起错,断言恒真(改动纪律「守卫与被验对象同源」)。
 */
// ⚠️ 必须是第一个 import:Next 服务端启动时就是这样装 AsyncLocalStorage 的。
// Next 的上下文存储在**模块加载那一刻**读这个全局(`client/components/async-local-storage.js`),
// 晚了就退化成一个 run() 即抛错的假实现 —— 下面的「静态生成上下文」就搭不起来。
import 'next/dist/server/node-environment';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { cookies, headers } from 'next/headers';
import { redirect, notFound } from 'next/navigation';
import { staticGenerationAsyncStorage } from 'next/dist/client/components/static-generation-async-storage.external';
import { handleError } from '../src/lib/api';
import { DomainError } from '../src/lib/domainError';

type StaticStore = Parameters<typeof staticGenerationAsyncStorage.run>[0];

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** 在 `next build` 预渲染路由处理器时的那个上下文里跑 fn,返回它抛出的东西。 */
function thrownDuringStaticGeneration(fn: () => unknown, extra: Record<string, unknown> = {}): unknown {
  const store = { isStaticGeneration: true, urlPathname: '/api/probe', ...extra } as unknown as StaticStore;
  try {
    staticGenerationAsyncStorage.run(store, fn);
  } catch (e) {
    return e;
  }
  return assert.fail('在静态生成上下文里调用它,Next 应当抛出信号,却正常返回了');
}

function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return assert.fail('预期抛出,却正常返回了');
}

function muteConsoleError(t: TestContext) {
  return t.mock.method(console, 'error', () => {});
}

function assertRethrown(t: TestContext, signal: unknown, label: string) {
  const logged = muteConsoleError(t);
  assert.throws(
    () => handleError(signal),
    (x: unknown) => x === signal,
    `handleError 必须把 ${label} 原样抛回给 Next,而不是返回 500`,
  );
  assert.equal(logged.mock.callCount(), 0, `${label} 不是异常,不许写「未预期异常」日志`);
}

test('构建期静态预渲染时 cookies() 抛的动态信号:原样抛回、不打日志', (t) => {
  const signal = thrownDuringStaticGeneration(() => cookies());
  // 前置断言:夹具真的产出了构建日志里那一种错误 —— 否则下面红了也说不出根因
  assert.match(msg(signal), /^Dynamic server usage: Route \/api\/probe couldn't be rendered statically because it used `cookies`/);
  assertRethrown(t, signal, 'cookies() 的动态信号');
});

test('构建期静态预渲染时 headers() 抛的动态信号:原样抛回、不打日志', (t) => {
  const signal = thrownDuringStaticGeneration(() => headers());
  assert.match(msg(signal), /^Dynamic server usage: Route \/api\/probe couldn't be rendered statically because it used `headers`/);
  assertRethrown(t, signal, 'headers() 的动态信号');
});

test('dynamic = "error" 的路由读了 cookies:让构建失败的那个信号必须原样抛回', (t) => {
  const signal = thrownDuringStaticGeneration(() => cookies(), { dynamicShouldError: true });
  assert.match(msg(signal), /with `dynamic = "error"` couldn't be rendered statically because it used `cookies`/);
  assertRethrown(t, signal, 'dynamic="error" 的构建失败信号');
});

test('路由处理器里的 redirect():原样抛回,由 Next 翻成跳转响应', (t) => {
  const signal = thrownBy(() => redirect('/login'));
  assert.equal(msg(signal), 'NEXT_REDIRECT');
  assertRethrown(t, signal, 'redirect() 信号');
});

test('路由处理器里的 notFound():原样抛回,由 Next 翻成 404', (t) => {
  const signal = thrownBy(() => notFound());
  assert.equal(msg(signal), 'NEXT_NOT_FOUND');
  assertRethrown(t, signal, 'notFound() 信号');
});

test('普通异常:仍是 500 + 通用文案 + 一行「未预期异常」日志', async (t) => {
  const logged = muteConsoleError(t);
  const res = handleError(new Error('connect ECONNREFUSED 127.0.0.1:5432'));
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { ok: false, error: '服务器错误,请稍后重试' });
  assert.equal(logged.mock.callCount(), 1);
  assert.match(String(logged.mock.calls[0].arguments[0]), /^\[api\] 未预期异常 Error: connect ECONNREFUSED/);
});

test('消息照抄动态信号的普通 Error:不放行(判据是类型,不是消息)', async (t) => {
  const real = thrownDuringStaticGeneration(() => cookies());
  const logged = muteConsoleError(t);
  // 抛出来要在这里接住并点名 —— 否则红的只是一句 Next 原文,看不出拆掉的是哪条判据
  const res = (() => {
    try {
      return handleError(new Error(msg(real)));
    } catch {
      return assert.fail('handleError 按消息放行了一个普通 Error —— 任何带这句话的真故障都会被抛出去、不留日志');
    }
  })();
  assert.equal(res.status, 500);
  assert.equal(logged.mock.callCount(), 1);
});

test('既有三档照旧:401 / 403 / DomainError 自带状态码,且都不进错误日志', async (t) => {
  const logged = muteConsoleError(t);

  const unauth = handleError(new Error('UNAUTHENTICATED'));
  assert.equal(unauth.status, 401);
  assert.deepEqual(await unauth.json(), { ok: false, error: '请先登录' });

  const forbidden = handleError(new Error('FORBIDDEN'));
  assert.equal(forbidden.status, 403);
  assert.deepEqual(await forbidden.json(), { ok: false, error: '无权限' });

  class ProbeError extends DomainError {}
  const domain = handleError(new ProbeError('该奖金已结算,无法取消', 409));
  assert.equal(domain.status, 409);
  assert.deepEqual(await domain.json(), { ok: false, error: '该奖金已结算,无法取消' });

  assert.equal(logged.mock.callCount(), 0, '业务拒绝不是故障,不许进服务端错误日志');
});
