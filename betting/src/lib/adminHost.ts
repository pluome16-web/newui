import 'server-only';
import { headers } from 'next/headers';
import { cachedTenantByHost } from './tenantCache';

// Backoffice domain separation. The platform backoffice and each tenant's
// backoffice live on DIFFERENT hosts:
//   - platform backoffice  -> PLATFORM_ADMIN_HOST   (super/platform operators)
//   - tenant backoffice     -> that tenant's own host (its operators only)
// When PLATFORM_ADMIN_HOST is unset, separation is OFF (dev convenience): any
// operator may use any admin host. When set, it is enforced at login and on
// every operator session.

/**
 * 平台后台专用域名(不设 = 域名分离关闭,本地开发常态)。
 *
 * **导出它是为了让「绑定租户域名」那条路能拒绝它**(2026-08-27 用户拍板):
 * 别处再读一遍 `process.env.PLATFORM_ADMIN_HOST` 就是同一个口径写两遍 ——
 * 而这里做的是去端口 + 小写 + trim,抄漏任何一步都会让检查在某些写法下失效。
 */
export function platformHost(): string | null {
  const h = (process.env.PLATFORM_ADMIN_HOST || '').split(':')[0].toLowerCase().trim();
  return h || null;
}

export type AdminContext =
  | { enforced: false }
  | { enforced: true; kind: 'platform' }
  | { enforced: true; kind: 'tenant'; tenantId: string }
  | { enforced: true; kind: 'unknown' };

// Classify the current request host into a backoffice context.
export async function adminHostContext(): Promise<AdminContext> {
  const ph = platformHost();
  if (!ph) return { enforced: false };

  const host = (headers().get('host') ?? '').split(':')[0].toLowerCase();
  if (host === ph) return { enforced: true, kind: 'platform' };

  // **走已有的租户行缓存**(2026-08-27 从裸查询改过来)。这个函数在**每一个后台页面
  // 渲染和每一个后台接口调用**上都会跑一遍(`getOperator` 调它做域名分离判定),
  // 而一页要发 5~11 个请求 —— 原来那是一次纯粹重复的 `tenantDomain` 查询。
  //
  // 缓存的新鲜度对这条判定是够的:`tenantCache` 对 `Tenant` / `TenantDomain` 的
  // **任何写操作**都会自动失效(`invalidateOnWrite`,Prisma 中间件),所以「刚绑的域名
  // 立刻可用」「刚解绑的域名立刻失效」在同进程内是即时的,跨实例最多 2 秒。
  // ⚠️ 这与「缓存行不许喂给停用闸」那条不冲突:本函数**刻意放行 SUSPENDED**
  // (批五方案 B —— 停用只关下注、保留提现,而提现要有人审),它根本不看 status。
  const tenant = await cachedTenantByHost(host);
  if (tenant) {
    return { enforced: true, kind: 'tenant', tenantId: tenant.id };
  }
  return { enforced: true, kind: 'unknown' };
}

// Whether an operator is allowed to act in the given host context.
export function operatorMatchesContext(op: { tenantId: string | null }, ctx: AdminContext): boolean {
  if (!ctx.enforced) return true;
  if (ctx.kind === 'platform') return op.tenantId === null;
  if (ctx.kind === 'tenant') return op.tenantId === ctx.tenantId;
  return false; // unknown host serves no backoffice
}
