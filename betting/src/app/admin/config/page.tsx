import { pageGuard } from '@/lib/adminSession';
import { ConfigClient } from './ConfigClient';

export default async function ConfigPage() {
  await pageGuard('settings.manage', { tenantOnly: true });
  return <ConfigClient />;
}
