import { pageGuard } from '@/lib/adminSession';
import { eventTypeOptions } from '@/lib/analyticsSpec';
import { AnalyticsClient } from './AnalyticsClient';

export default async function TenantAnalyticsPage() {
  await pageGuard('analytics.view', { side: 'tenant' });
  // 事件类型下拉**从注册表派生**(口径⑥),在服务端算好传下去 ——
  // 客户端另抄一份的话,新增事件型时下拉不会更新,而没有任何东西会红。
  return <AnalyticsClient isPlatform={false} typeOptions={eventTypeOptions()} />;
}
