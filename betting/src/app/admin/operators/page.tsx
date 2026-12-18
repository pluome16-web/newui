import { pageGuard } from '@/lib/adminSession';
import { OperatorsClient } from './OperatorsClient';

export default async function TenantOperatorsPage() {
  const op = await pageGuard('operators.manage', { side: 'tenant' });
  return <OperatorsClient isPlatform={false} section="operators" meId={op.id} meIsSuper={op.isSuper} />;
}
