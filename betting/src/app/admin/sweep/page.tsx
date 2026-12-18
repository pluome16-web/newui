import { pageGuard } from '@/lib/adminSession';
import { SweepClient } from './SweepClient';

export default async function SweepPage() {
  await pageGuard('recon.manage', { tenantOnly: true });
  return <SweepClient />;
}
