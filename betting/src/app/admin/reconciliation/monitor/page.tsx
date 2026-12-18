import { pageGuard } from '@/lib/adminSession';
import { MonitorClient } from './MonitorClient';

export default async function ReconciliationMonitorPage() {
  await pageGuard('recon.manage', { tenantOnly: true });
  return <MonitorClient />;
}
