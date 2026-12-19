import { getCurrentUser } from '@/lib/auth';
import { resolveTenant } from '@/lib/tenant';

/**
 * 登录 / 注册页的「已经登录了吗」:与外壳布局(`../layout.tsx` 的 `currentMember`)同一口径 ——
 * 会话(`getCurrentUser`,停用账号 / 停用租户 = 未登录)且会话租户 = 本域名租户,才算已登录。
 */
export async function signedInHere(): Promise<boolean> {
  const [user, tenant] = await Promise.all([getCurrentUser(), resolveTenant()]);
  return Boolean(user && tenant && user.tenantId === tenant.id);
}

/** 地址栏参数取第一个值(`?next=a&next=b` 只认 a)。 */
export function firstParam(v: string | string[] | undefined): string | null {
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === 'string' && s.length > 0 ? s : null;
}
