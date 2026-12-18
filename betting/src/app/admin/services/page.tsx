import { pageGuard } from '@/lib/adminSession';
import { isInstanceMode } from '@/lib/deploymentMode';
import { ServicesClient } from './ServicesClient';

// 谁都能看服务状况;跨租户数据由接口按会话决定给不给,不看这一页传了什么。
// 读者(T11,D-314)由这里直接定、不等接口:租户侧按部署形态分实例 / 中心托管两种说法 ——
// 从接口数据里推的话,数据回来之前页头会先闪一句别的读者的话。
export default async function TenantServicesPage() {
  await pageGuard('dashboard.view', { side: 'tenant' });
  return <ServicesClient audience={isInstanceMode() ? 'instance' : 'central'} />;
}
