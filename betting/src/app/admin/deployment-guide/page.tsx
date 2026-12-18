import { pageGuard } from '@/lib/adminSession';
import { DeploymentGuideClient } from './DeploymentGuideClient';

export const dynamic = 'force-dynamic';

export default async function TenantDeploymentGuidePage() {
  await pageGuard('settings.manage', { side: 'tenant' });
  return <DeploymentGuideClient />;
}
