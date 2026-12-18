import 'server-only';
import { clientIp } from './clientIp';
import crypto from 'node:crypto';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { prisma } from './prisma';
import { randomSeed } from './provablyFair';
import { ALL_PERMISSION_KEYS, TENANT_SCOPE_PERMISSIONS, TENANT_SUPER_ROLE_NAME, isPlatformOnlyPermission } from './permissions';
import { adminHostContext, operatorMatchesContext } from './adminHost';
import { homePathOf, loginPathOf, sideOfOperator, type AdminSide } from './adminSides';
import { deniedRedirectPath } from './adminDeniedNotice';
import type { Operator, AdminRole } from '@prisma/client';
import { cookieSecure } from './cookieSecurity';

// The admin backoffice uses a SEPARATE session cookie + a separate identity
// store (Operator), so players can never reach the backoffice.
export const ADMIN_SESSION_COOKIE = 'bs_admin_session';
const TTL_DAYS = 7;

export type OperatorWithRole = Operator & { role: AdminRole | null };

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export async function createAdminSession(operatorId: string): Promise<void> {
  const token = randomSeed(32);
  const expiresAt = new Date(Date.now() + TTL_DAYS * 24 * 60 * 60 * 1000);
  const h = headers();
  const userAgent = h.get('user-agent')?.slice(0, 256) ?? null;
  const ip = clientIp(h)?.slice(0, 64) ?? null;

  await prisma.operatorSession.create({
    data: { operatorId, tokenHash: hashToken(token), expiresAt, userAgent, ip },
  });
  cookies().set(ADMIN_SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: cookieSecure(),
    path: '/',
    expires: expiresAt,
  });
}

/**
 * 踢掉这个算子**除当前浏览器之外**的全部会话。改密后调用。
 *
 * 「留当前」不是体贴,是必须的:不留的话改完密码当场被登出,看起来像改失败了 ——
 * 而人的下一步是拿旧密码再登一次,那时旧密码已经不好使,于是他会以为账号坏了。
 * 「踢别人」也是必须的:改密最常见的动机就是「怀疑口令泄漏」,留着旧会话等于没改。
 */
export async function revokeOtherAdminSessions(operatorId: string): Promise<number> {
  const token = cookies().get(ADMIN_SESSION_COOKIE)?.value;
  const res = await prisma.operatorSession.deleteMany({
    where: { operatorId, ...(token ? { NOT: { tokenHash: hashToken(token) } } : {}) },
  });
  return res.count;
}

export async function destroyAdminSession(): Promise<void> {
  const token = cookies().get(ADMIN_SESSION_COOKIE)?.value;
  if (token) await prisma.operatorSession.deleteMany({ where: { tokenHash: hashToken(token) } });
  cookies().delete(ADMIN_SESSION_COOKIE);
}

// Current operator (with role), or null.
export async function getOperator(): Promise<OperatorWithRole | null> {
  const token = cookies().get(ADMIN_SESSION_COOKIE)?.value;
  if (!token) return null;
  // **一次查询取回会话 + 算子 + 角色**(2026-08-27 从两次合并)。
  // 这个函数在**每一个后台页面渲染和每一个后台接口调用**上都会跑一遍,
  // 而一页要发 5~11 个请求 —— 省下的那一次往返是按「请求数 × 每次」计的。
  // 语义完全不变:原来就是「按 session.operatorId 取算子」,这里换成关系取。
  const session = await prisma.operatorSession.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { operator: { include: { role: true } } },
  });
  if (!session) return null;
  if (session.expiresAt < new Date()) {
    await prisma.operatorSession.delete({ where: { id: session.id } }).catch(() => {});
    return null;
  }
  const operator = session.operator;
  if (!operator || operator.status !== 'ACTIVE') return null;
  // Domain separation: a platform operator may only act on the platform admin
  // host; a tenant operator only on its own tenant host. No-op when separation
  // is disabled (PLATFORM_ADMIN_HOST unset).
  if (!operatorMatchesContext(operator, await adminHostContext())) return null;
  return operator;
}

// A tenant super = either the isSuper flag or the locked 超级管理员 role. Both
// grant ALL tenant-scope permissions dynamically (new permissions included
// automatically), so tenant admins never need per-permission configuration.
export function isTenantSuper(op: OperatorWithRole): boolean {
  return op.tenantId !== null && (op.isSuper || op.role?.name === TENANT_SUPER_ROLE_NAME);
}

// Effective permissions, by scope:
//  - platform super  -> everything, incl. platform-only keys.
//  - tenant super    -> all tenant-scope permissions (everything except the
//    platform-only keys, see PLATFORM_ONLY_PERMISSIONS).
//  - otherwise       -> the role's stored permissions.
export function operatorPermissions(op: OperatorWithRole): string[] {
  if (op.tenantId === null) return op.isSuper ? ALL_PERMISSION_KEYS : op.role?.permissions ?? [];
  if (isTenantSuper(op)) return TENANT_SCOPE_PERMISSIONS;
  return op.role?.permissions ?? [];
}

export function hasPermission(op: OperatorWithRole, key: string): boolean {
  if (op.tenantId === null) return op.isSuper || (op.role?.permissions ?? []).includes(key);
  // 租户超管:平台专属键一律没有(集合判,不点名 —— 2026-09-04 前这里硬编码 `key !== 'tenants.manage'`,
  // 新增第二个平台专属键就会漏,见 permissions.ts 的 PLATFORM_ONLY_PERMISSIONS)。
  if (isTenantSuper(op)) return !isPlatformOnlyPermission(key);
  return (op.role?.permissions ?? []).includes(key);
}

export async function requireOperator(): Promise<OperatorWithRole> {
  const op = await getOperator();
  if (!op) throw new Error('UNAUTHENTICATED');
  return op;
}

export async function requirePermission(key: string): Promise<OperatorWithRole> {
  const op = await requireOperator();
  if (!hasPermission(op, key)) throw new Error('FORBIDDEN');
  return op;
}

/**
 * 后台页面的服务端准入闸:没会话 → 去登录页;权限不够 → 回自己那侧首页;
 * **身份与页面不在同一侧 → 回自己那侧首页**。
 *
 * `side` 是 2026-08-13 拆地址时加的。`AdminRootLayout` 已经用 `accessVerdict` 挡过一次,
 * 这里再挡一次是**故意的**:数据隔离是本项目铁律,一页的准入不该全押在上一层 ——
 * 上一层改坏了,这些页面会静默地对错误的人渲染。代价是一行,不是一套分岔。
 *
 * 老的 `tenantOnly: true` 就是 `side: 'tenant'`(平台运营经营的是租户,不是某个租户的日常数据),
 * 保留写法不动,免得为了统一名字去动 19 个调用点。
 */
export async function pageGuard(
  key?: string,
  opts: { tenantOnly?: boolean; side?: AdminSide } = {},
): Promise<OperatorWithRole> {
  const want: AdminSide | undefined = opts.side ?? (opts.tenantOnly ? 'tenant' : undefined);
  const op = await getOperator();
  if (!op) redirect(loginPathOf(want ?? 'tenant'));
  const mine = sideOfOperator(op.tenantId);
  if (want && mine !== want) redirect(homePathOf(mine));
  // 键可以不传:有些页面的准入不是「一个权限键」(审批待办任何租户操作员都能看自己的;
  // 六合彩是「建期/录入/审核」三选一)。那些页面仍然要走这道闸拿到 side 判定。
  // 权限不够:仍然弹回自己那侧首页(**判定一字未改**),只是地址上多带一个「为什么」,
  // 首页读回来说一句人话(TW2 #39)。被拒地址取自 `x-pathname`(与 `AdminRootLayout` 同源);
  // 编码规则与边界见 `adminDeniedNotice.ts`。
  if (key && !hasPermission(op, key)) {
    redirect(deniedRedirectPath({ side: mine, why: 'permission', pathname: headers().get('x-pathname') }));
  }
  return op;
}
