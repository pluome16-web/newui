import { requireOperator } from '@/lib/adminSession';
import { homePathOf } from '@/lib/adminSides';
// 表单**只有一份**,两侧共用(与「我的账号安全」两侧共用 AdminTwoFactor 同一做法)。
import { ChangePasswordForm } from '@/app/admin/change-password/ChangePasswordForm';

export default async function PlatformChangePasswordPage() {
  const op = await requireOperator();
  return <ChangePasswordForm forced={op.mustChangePassword} homePath={homePathOf('platform')} />;
}
