import { getCurrentUser, getUserEvenIfSiteSuspended } from '@/lib/auth';
import { resolveTenant } from '@/lib/tenant';

/**
 * /v2 各页的「已经登录了吗」:会话(`getCurrentUser`,停用账号 / 停用租户 = 未登录)且会话租户 = 本域名租户,才算已登录。
 */
export async function signedInHere(): Promise<boolean> {
  return ofThisSite(getCurrentUser());
}

/**
 * 同上,但**本站停用时也算已登录**:只给停用后仍开放的那几页(个人中心、资金明细、提款、钱包管理、安全中心),
 * 以及登录 / 注册页判「该送去哪」用。别的页一律用上面那个。
 */
export async function signedInEvenIfSuspended(): Promise<boolean> {
  return ofThisSite(getUserEvenIfSiteSuspended());
}

async function ofThisSite(session: ReturnType<typeof getCurrentUser>): Promise<boolean> {
  const [user, tenant] = await Promise.all([session, resolveTenant()]);
  return Boolean(user && tenant && user.tenantId === tenant.id);
}

/** 地址栏参数取第一个值(`?next=a&next=b` 只认 a)。 */
export function firstParam(v: string | string[] | undefined): string | null {
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === 'string' && s.length > 0 ? s : null;
}
