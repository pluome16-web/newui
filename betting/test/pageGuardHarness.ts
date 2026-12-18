import { createRequire } from 'node:module';
import type * as React from 'react';

/**
 * **拿真的 `pageGuard` 跑一遍**的测试夹具(TW2,2026-09-21)。
 *
 * ── 为什么要有它 ──────────────────────────────────────────────────────────
 * `pageGuard` 长在带 `server-only` 的 `adminSession.ts` 里,又要读 `next/headers` 的请求上下文,
 * 一直没有行为断言 —— 现有 `adminSides` 系列只钉「每页写了 side」这种源码形状。
 * 而「没权限的人不能进」是隔离面:只有源码守卫的话,把那一行 `redirect` 删掉,
 * 「页面里还写着 pageGuard」照样为真。这里把它跑起来,断言**结论**(放行 / 弹回到哪)。
 *
 * ── 怎么跑起来的 ──────────────────────────────────────────────────────────
 * 测试进程里没有请求上下文,也没有数据库。做法是在 `require.cache` 里预先塞好四个模块的替身
 * (`next/headers` · `next/navigation` · `./prisma` · `./tenantCache`),再**首次**加载 `adminSession`:
 *   · `redirect()` 抛一个带目标地址的哨兵(真实的 `redirect` 也是靠抛来中断渲染的);
 *   · `prisma.operatorSession.findUnique` 返回夹具里那个操作员;
 *   · `PLATFORM_ADMIN_HOST` 置空 = 域名分离关闭,`adminHostContext` 不碰租户缓存。
 * 判定代码(`getOperator` / `hasPermission` / `pageGuard`)是真的,没有被替身代劳。
 */

export interface GuardOperator {
  id: string;
  tenantId: string | null;
  isSuper: boolean;
  role: { name: string; permissions: string[] } | null;
}

export type GuardOutcome =
  | { kind: 'pass' }
  | { kind: 'redirect'; to: string }
  | { kind: 'error'; message: string };

class RedirectSentinel extends Error {
  constructor(readonly to: string) {
    super(`NEXT_REDIRECT:${to}`);
  }
}

interface GuardState {
  operator: GuardOperator | null;
  pathname: string | null;
}
const state: GuardState = { operator: null, pathname: null };

type PageGuard = (
  key?: string,
  opts?: { tenantOnly?: boolean; side?: 'platform' | 'tenant' },
) => Promise<unknown>;

let cachedGuard: PageGuard | null = null;

function install(req: NodeRequire, id: string, exports: unknown): void {
  const filename = req.resolve(id);
  req.cache[filename] = {
    id: filename,
    filename,
    loaded: true,
    exports,
    children: [],
    paths: [],
  } as unknown as NodeJS.Module;
}

function loadPageGuard(): PageGuard {
  if (cachedGuard) return cachedGuard;
  process.env.PLATFORM_ADMIN_HOST = '';
  const req = createRequire(__filename);

  install(req, 'next/headers', {
    cookies: () => ({
      get: (name: string) => (state.operator && name === 'bs_admin_session' ? { value: 'harness-token' } : undefined),
      set: () => undefined,
      delete: () => undefined,
    }),
    headers: () => ({
      get: (name: string) => (name === 'x-pathname' ? state.pathname : null),
    }),
  });
  install(req, 'next/navigation', {
    redirect: (to: string) => {
      throw new RedirectSentinel(to);
    },
  });
  install(req, '../src/lib/prisma', {
    prisma: {
      // 概览页的引用链里有缓存模块在 import 期挂 Prisma 中间件,替身接住即可。
      $use: () => undefined,
      operatorSession: {
        findUnique: async () => {
          const op = state.operator;
          if (!op) return null;
          return {
            id: 'harness-session',
            expiresAt: new Date(Date.now() + 3_600_000),
            operator: { ...op, status: 'ACTIVE', mustChangePassword: false, email: 'harness@example.test' },
          };
        },
        delete: async () => undefined,
      },
      // 两个首页的「有权限」分支要用到的查询:全部返回空(租户行查不到 → 走通用计数兜底那一支)。
      tenant: { findUnique: async () => null, count: async () => 0 },
      user: { count: async () => 0 },
      gameRound: { count: async () => 0 },
      lotteryBet: { count: async () => 0 },
      transaction: { count: async () => 0 },
      account: { findMany: async () => [] },
      // 「我的通知」页首屏直出读收件箱(TW3):一封都没有。准入测试只看放行 / 弹回,不看内容;
      // 收件箱读侧的口径有自己的行为断言(`adminInboxUnread.test.ts`,内存替身能真的筛选)。
      notification: { findMany: async () => [], count: async () => 0 },
      notificationRead: { findMany: async () => [] },
    },
  });
  install(req, '../src/lib/tenantCache', { cachedTenantByHost: async () => null });

  const mod = req('../src/lib/adminSession') as { pageGuard: PageGuard };
  cachedGuard = mod.pageGuard;
  return cachedGuard;
}

/** 装好替身之后,返回两个首页的默认导出(`/admin` 与 `/platform`)。`state` 由 `runPageGuard` 之外的调用方用 `asOperator` 设。 */
export type HomePage = (props: { searchParams?: Record<string, string | string[] | undefined> }) => Promise<React.ReactElement>;

export async function loadHomePages(): Promise<{ tenantHome: HomePage; platformHome: HomePage }> {
  loadPageGuard();
  const tenantMod = await import('../src/app/admin/page');
  const platformMod = await import('../src/app/platform/page');
  return { tenantHome: tenantMod.default as unknown as HomePage, platformHome: platformMod.default as unknown as HomePage };
}

/**
 * 装好替身(幂等)。要在替身之后才 import 的页面文件(`await import('../src/app/admin/inbox/page')`),
 * 必须先调它 —— 页面里的 `pageGuard` 是真的,但它依赖的 `next/headers` 等要先换成替身。
 */
export function installGuardHarness(): void {
  loadPageGuard();
}

/**
 * 以 `operator`(`null` = 未登录)的身份,在 `pathname` 上**渲染一个服务端页面组件**(`page()` = 页面文件的默认导出),
 * 返回它的准入结论:放行(页面返回了元素)/ 弹回到哪 / 别的错误。TW3(2026-09-21)加 ——
 * 拿**页面自己**写的那一行 `pageGuard(…)` 跑,而不是在测试里另写一遍「这一页该怎么拦」:
 * 后者改页面不会红(测试拿自己的参数跑,与页面无关)。
 */
export async function runPageComponent(args: {
  page: () => Promise<unknown>;
  operator: GuardOperator | null;
  pathname: string;
}): Promise<GuardOutcome> {
  loadPageGuard();
  state.operator = args.operator;
  state.pathname = args.pathname;
  try {
    await args.page();
    return { kind: 'pass' };
  } catch (e) {
    if (e instanceof RedirectSentinel) return { kind: 'redirect', to: e.to };
    return { kind: 'error', message: e instanceof Error ? e.message : String(e) };
  }
}

/** 之后的替身请求以这个操作员的身份进行(首页测试用)。 */
export function asOperator(operator: GuardOperator | null, pathname = '/'): void {
  state.operator = operator;
  state.pathname = pathname;
}

/** 以 `operator`(`null` = 未登录)的身份,在 `pathname` 上跑一次 `pageGuard(key, opts)`。 */
export async function runPageGuard(args: {
  operator: GuardOperator | null;
  pathname: string;
  key?: string;
  opts?: { tenantOnly?: boolean; side?: 'platform' | 'tenant' };
}): Promise<GuardOutcome> {
  const guard = loadPageGuard();
  state.operator = args.operator;
  state.pathname = args.pathname;
  try {
    await guard(args.key, args.opts);
    return { kind: 'pass' };
  } catch (e) {
    if (e instanceof RedirectSentinel) return { kind: 'redirect', to: e.to };
    return { kind: 'error', message: e instanceof Error ? e.message : String(e) };
  }
}

/** 四种操作员夹具(只描述身份形状,不进库):平台超管 · 平台普通角色 · 租户超管 · 只有「用户与权限 + 审计」的租户运营。 */
export const GUARD_OPERATORS: Readonly<Record<string, GuardOperator>> = {
  平台超管: { id: 'op-ps', tenantId: null, isSuper: true, role: null },
  平台普通角色: {
    id: 'op-pr', tenantId: null, isSuper: false,
    role: { name: '平台审计员', permissions: ['audit.view', 'reports.view'] },
  },
  租户超管: { id: 'op-ts', tenantId: 'tenant-1', isSuper: true, role: { name: '超级管理员', permissions: [] } },
  租户运营_仅用户与权限和审计: {
    id: 'op-to', tenantId: 'tenant-1', isSuper: false,
    role: { name: '权限与审计', permissions: ['operators.manage', 'audit.view'] },
  },
};
