import { pageGuard, hasPermission } from '@/lib/adminSession';
import { LotteryConfigClient } from './LotteryConfigClient';

export default async function Page() {
  const op = await pageGuard('lottery.manage', { tenantOnly: true });
  return <LotteryConfigClient canManage={hasPermission(op, 'lottery.manage')} />;
}
