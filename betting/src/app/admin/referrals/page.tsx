import { pageGuard } from '@/lib/adminSession';
import { tenantFilterOf } from '@/lib/adminScope';
import { listAdminReferrals } from '@/lib/adminReferralList';
import { ReferralsClient } from './ReferralsClient';

export default async function AdminReferralsPage() {
  const op = await pageGuard('referrals.view', { tenantOnly: true });
  // 首屏服务端直出;读侧与接口同一份实现。
  const data = await listAdminReferrals({ tenantFilter: tenantFilterOf(op) });
  return <ReferralsClient initialData={data.kind === 'daily' ? data : null} />;
}
