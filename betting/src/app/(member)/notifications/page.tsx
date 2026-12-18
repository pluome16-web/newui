import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { NotificationsClient } from './NotificationsClient';
import { MemberHeader } from '@/components/aurora/MemberHeader';
import { tenantById } from '@/lib/tenant';
import { isSupportEnabled } from '@/lib/supportIntegration';

export default async function NotificationsPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  const tenant = await tenantById(user.tenantId);

  return (
    <div className="space-y-3">
      <div className="px-1">
        <MemberHeader title="消息" subtitle="站内信与平台公告" />
      </div>

      <NotificationsClient supportEnabled={isSupportEnabled(tenant)} />
    </div>
  );
}
