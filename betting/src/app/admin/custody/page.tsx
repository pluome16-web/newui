import { pageGuard } from '@/lib/adminSession';
import { CustodyClient } from './CustodyClient';

export default async function Page() {
  await pageGuard('settings.manage', { tenantOnly: true });
  return <CustodyClient />;
}
