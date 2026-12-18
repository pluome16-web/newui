import { pageGuard } from '@/lib/adminSession';
import { OperatorsClient } from '../operators/OperatorsClient';

// 角色权限(2026-07-31 批 5 拆页)。原为「操作员管理」页的第二个 Tab ——
// 运营要改权限时想的是「角色能做什么」,而不是「先去操作员页,再点第二个页签」。
export default async function TenantRolesPage() {
  const op = await pageGuard('operators.manage', { side: 'tenant' });
  return <OperatorsClient isPlatform={false} section="roles" meId={op.id} meIsSuper={op.isSuper} />;
}
