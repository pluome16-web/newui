import { prisma } from './prisma';
import type { Tenant, Prisma } from '@prisma/client';
import { makeVersionedCache, invalidateOnWrite } from './versionedCache';

// 租户行的进程内缓存(§3.3 面一)。一次玩家页渲染里 layout / 标题 / 顶栏 / 页面
// 各自 resolveTenant 一遍 —— 同一行查 4 次;三方钱包每笔下注也要 tenantById 一次。
// 这张行"全实例相同、低频变更",是进程内缓存的标准客户。
//
// ── 什么不许走这里(§3.3 v2 裁定,守卫钉住)──────────────────────────────────
// **停用闸(tenantSuspended / assertTenantOperational)必须直读 status,不读缓存行。**
// 10 秒生效窗口对配置类字段是可接受取舍(提现有人工审兜底),对停用闸不是 ——
// 停用后还能下注 10 秒,正是批五刚关掉的那扇门。直读入口在 tenant.ts 的 *Fresh 系列。
//
// key 形态:`host:<host>` / `slug:<slug>` / `id:<id>` —— 三条查法一份快照体系。
// 值可以是 null(查无此租户):**负结果也缓存**,否则打一个不存在的域名会绕过缓存刷库。

const face = makeVersionedCache<Tenant | null>({
  name: 'tenant',
  versionKey: 'cache:tenant:version',
  async load(key: string): Promise<Tenant | null> {
    const sep = key.indexOf(':');
    const kind = key.slice(0, sep);
    const value = key.slice(sep + 1);
    if (kind === 'host') {
      const domain = await prisma.tenantDomain.findUnique({ where: { host: value }, include: { tenant: true } });
      return domain?.tenant ?? null;
    }
    if (kind === 'slug') return prisma.tenant.findUnique({ where: { slug: value } });
    if (kind === 'id') return prisma.tenant.findUnique({ where: { id: value } });
    throw new Error(`未知的租户缓存键形态:${key}`);
  },
});

// 结构性失效:Tenant / TenantDomain 任何写操作自动 bump(见 invalidateOnWrite 注释)。
invalidateOnWrite(['Tenant', 'TenantDomain'], () => face.bump());

export function cachedTenantByHost(host: string): Promise<Tenant | null> {
  return face.get(`host:${host.toLowerCase()}`);
}
export function cachedTenantBySlug(slug: string): Promise<Tenant | null> {
  return face.get(`slug:${slug}`);
}
export function cachedTenantById(id: string): Promise<Tenant | null> {
  return face.get(`id:${id}`);
}

/** 写侧调用(后台改租户配置/状态/域名后):让全实例 ≤2s 重载;漏接的写路径由
 *  10s 绝对 TTL 兜底(见 versionedCache 头注释 —— 漏接不是缺陷,是退化到 10s)。 */
export function bumpTenantCache(): Promise<void> {
  return face.bump();
}
export function bumpTenantCacheInTx(tx: Prisma.TransactionClient): Promise<void> {
  return face.bumpInTx(tx);
}
export function invalidateLocalTenantCache(): void {
  face.invalidateLocal();
}

/** 测试后门。生产路径不调用。 */
export function _clearTenantCacheForTest(): void {
  face._clearForTest();
}
