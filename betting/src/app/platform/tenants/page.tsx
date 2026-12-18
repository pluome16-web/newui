import { headers } from 'next/headers';
import { siteOriginOf } from '@/lib/adminSiteUrl';
import { pageGuard } from '@/lib/adminSession';
import { listPlatformTenants } from '@/lib/adminTenantList';
import { toJsonSafe } from '@/lib/api';
import { TenantManager } from './TenantManager';

export default async function TenantsPage() {
  await pageGuard('tenants.manage');
  // 首屏服务端直出;一律过 `toJsonSafe`(与接口 `jsonOk` 同一个序列化器)。
  // 玩家站地址的协议与端口从**本次请求**算一次,当 props 传给客户端 ——
  // 客户端不许自己读 `window.location`(服务端拿不到,两边算出的字符串不同 = 水合失败)。
  const h = headers();
  const siteOrigin = siteOriginOf(h.get('host'), h.get('x-forwarded-proto'));
  const { tenants } = toJsonSafe(await listPlatformTenants());
  return <TenantManager initialTenants={tenants} siteOrigin={siteOrigin} />;
}
