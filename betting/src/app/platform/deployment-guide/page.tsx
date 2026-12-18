// 由 2026-08-13「平台/租户后台地址分离」拆出(PRD `2026-08-12-admin-url-split` 批 C)。
// **拆的是「这一页给谁看、怎么组装」,不是「这个数怎么算、长什么样」** ——
// 展示组件与查询层两侧共用、只搬不抄:抄成两份必然漂,而漂掉的形态是
// 同一笔钱在两个后台长得不一样。
import { pageGuard } from '@/lib/adminSession';
import { DeploymentGuideClient } from '@/app/admin/deployment-guide/DeploymentGuideClient';

export const dynamic = 'force-dynamic';

// 平台侧走 `tenants.manage`(与菜单/数据接口同键);租户侧那份走 `settings.manage`。
// 原来是一页里按身份判键 —— 拆开之后各自只有一个键,读的人不用再推。
export default async function PlatformDeploymentGuidePage() {
  await pageGuard('tenants.manage', { side: 'platform' });
  return <DeploymentGuideClient />;
}
