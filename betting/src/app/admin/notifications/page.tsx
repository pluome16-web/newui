import { pageGuard } from '@/lib/adminSession';
import { AdminNotificationsClient } from './AdminNotificationsClient';

// 租户侧「站内信/公告」:发给自己的玩家。平台侧的「通知租户」在 /platform/notifications。
export default async function TenantNotificationsPage() {
  await pageGuard('notifications.manage', { side: 'tenant' });
  return <AdminNotificationsClient isPlatform={false} tenants={[]} />;
}
