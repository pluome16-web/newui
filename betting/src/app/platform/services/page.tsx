// 由 2026-08-13「平台/租户后台地址分离」拆出(PRD `2026-08-12-admin-url-split` 批 C)。
// **拆的是「这一页给谁看、怎么组装」,不是「这个数怎么算、长什么样」** ——
// 展示组件与查询层两侧共用、只搬不抄:抄成两份必然漂,而漂掉的形态是
// 同一笔钱在两个后台长得不一样。
import { pageGuard } from '@/lib/adminSession';
import { ServicesClient } from '@/app/admin/services/ServicesClient';

// 谁都能看服务状况;跨租户数据由接口按会话决定给不给,不看这一页传了什么。
// 读者(T11,D-314)由这里直接定、不等接口:这一页只有平台运营进得来(`side: 'platform'`)。
export default async function PlatformServicesPage() {
  await pageGuard('dashboard.view', { side: 'platform' });
  return <ServicesClient audience="platform" />;
}
