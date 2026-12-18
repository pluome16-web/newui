import { requireOperator } from '@/lib/adminSession';
import { homePathOf } from '@/lib/adminSides';
import { ChangePasswordForm } from './ChangePasswordForm';

// 「修改密码」—— **不挂权限**(与「我的账号安全」同一判据):每个能登进后台的人
// 都必须改得了自己的密码。挂上任何权限键都会造出「有些操作员永远换不掉初始口令」的洞。
export default async function TenantChangePasswordPage() {
  const op = await requireOperator();
  return <ChangePasswordForm forced={op.mustChangePassword} homePath={homePathOf('tenant')} />;
}
