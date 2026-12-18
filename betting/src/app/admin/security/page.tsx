import { requireOperator } from '@/lib/adminSession';
import { homePathOf, loginPathOf } from '@/lib/adminSides';
import { mustBindTwoFactor } from '@/lib/operatorSecuritySpec';
import { operator2faPolicyFor } from '@/lib/operatorTwoFactorPolicy';
import { PageTitle } from '../PageTitle';
import { AdminTwoFactor } from './AdminTwoFactor';

// 「我的账号安全」—— **不挂权限**:每个能登进后台的人都该管得了自己这一份。
// 挂上任何一个权限键都会造出「有些操作员永远开不了两步验证」的洞。
//
// 强制态(T36):超管没开两步验证时,`AdminRootLayout` 把别的页全弹回这里且不套外壳;
// 这里只负责把「是不是强制态 · 是不是超管」告诉组件 —— **判定不在这里**(闸只有共用外壳那一处)。
export default async function TenantSecurityPage() {
  const op = await requireOperator();
  const twoFactorOn = await operator2faPolicyFor(op);
  const forced = mustBindTwoFactor(op, twoFactorOn);
  return (
    <div>
      {!forced && <PageTitle title="账号安全" desc="给自己的后台账号加一道两步验证。这里只管你自己,不影响其他操作员。" />}
      <AdminTwoFactor forced={forced} isSuper={op.isSuper} twoFactorOn={twoFactorOn} homePath={homePathOf('tenant')} loginPath={loginPathOf('tenant')} />
    </div>
  );
}
