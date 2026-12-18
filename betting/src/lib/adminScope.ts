import 'server-only';
import { requireOperator, hasPermission } from './adminSession';

// Resolve admin scope from the operator session and (optionally) enforce a
// permission.
//
// Two different scopes are returned:
//  - tenantFilter: DATA scope. Platform operators (tenantId === null) see all
//    tenants ({}); tenant operators see only their own tenant.
//  - accountScope: ACCOUNT-MANAGEMENT scope (operators/roles). Each org manages
//    ONLY its own accounts — platform manages platform accounts (tenantId null),
//    a tenant manages its own. Platform and tenants are fully separated, and
//    tenants are separated from each other.
/**
 * 从**已经拿到的** operator 推出数据作用域。纯函数,不查库。
 *
 * 页面(服务端组件)走的是 `pageGuard`,它已经取过一次会话;要再拿 `tenantFilter`
 * 的话不该重跑 `adminScope`(那是又一轮鉴权查询)。口径与下面 `adminScope` 里那行
 * **必须是同一份** —— 各写一遍的失败形态是页面和接口的租户过滤不一致,
 * 而这是本项目的铁律面(多租户隔离)。
 */
export function tenantFilterOf(operator: { tenantId: string | null }): { tenantId?: string } {
  return operator.tenantId === null ? {} : { tenantId: operator.tenantId };
}

/**
 * 从**已经拿到的** operator 推出账号管理作用域(平台管平台的账号,租户管自己的)。
 * 纯函数,不查库。与下面 `adminScope` 里那行必须是同一份 —— 各写一遍的失败形态是
 * 页面和接口看到的审计范围不一样,而这是隔离面。
 */
export function accountScopeOf(operator: { tenantId: string | null }): { tenantId: string | null } {
  return { tenantId: operator.tenantId };
}

export async function adminScope(permission?: string, opts: { tenantOnly?: boolean } = {}) {
  const operator = await requireOperator();
  if (permission && !hasPermission(operator, permission)) throw new Error('FORBIDDEN');
  // Tenant-business endpoints must reject platform operators — the platform does
  // not operate an individual tenant's data (users/withdrawals/etc.).
  if (opts.tenantOnly && operator.tenantId === null) throw new Error('FORBIDDEN');
  const isSuper = operator.isSuper;
  const isPlatform = operator.tenantId === null;
  // Direct ternary so TS narrows operator.tenantId to a non-null string in the
  // tenant branch (Prisma UserWhereInput.tenantId requires string).
  const tenantFilter = tenantFilterOf(operator);
  const accountScope = accountScopeOf(operator);
  return { operator, isSuper, isPlatform, tenantFilter, accountScope };
}
