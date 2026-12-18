// 由 2026-08-13「平台/租户后台地址分离」拆出(PRD `2026-08-12-admin-url-split` 批 C)。
// **拆的是「这一页给谁看、怎么组装」,不是「这个数怎么算、长什么样」** ——
// 展示组件与查询层两侧共用、只搬不抄:抄成两份必然漂,而漂掉的形态是
// 同一笔钱在两个后台长得不一样。
import { requireOperator } from '@/lib/adminSession';
import { homePathOf, loginPathOf } from '@/lib/adminSides';
import { mustBindTwoFactor } from '@/lib/operatorSecuritySpec';
import { operator2faPolicyFor } from '@/lib/operatorTwoFactorPolicy';
import { PageTitle } from '@/app/admin/PageTitle';
import { AdminTwoFactor } from '@/app/admin/security/AdminTwoFactor';
import { PlatformTwoFactorSwitch } from '@/app/admin/security/PlatformTwoFactorSwitch';

// 「我的账号安全」—— **不挂权限**:每个能登进后台的人都该管得了自己这一份。
// 挂上任何一个权限键都会造出「有些操作员永远开不了两步验证」的洞。
// 也**不挂 side**:它管的是「你自己这个账号」,与你在哪一侧无关 ——
// 挂了 side 反而会让走错门的人连自己的两步验证都开不了。
//
// 强制态(T36):平台超管没开两步验证时,`AdminRootLayout` 把别的页全弹回这里且不套外壳;
// 这里只把「是不是强制态 · 是不是超管」告诉组件 —— 判定不在这里(闸只有共用外壳那一处)。
export default async function PlatformSecurityPage() {
  const op = await requireOperator();
  const twoFactorOn = await operator2faPolicyFor(op);
  const forced = mustBindTwoFactor(op, twoFactorOn);
  return (
    <div>
      {!forced && <PageTitle title="账号安全" desc="给自己的后台账号加一道两步验证。这里只管你自己,不影响其他操作员。" />}
      <AdminTwoFactor forced={forced} isSuper={op.isSuper} twoFactorOn={twoFactorOn} homePath={homePathOf('platform')} loginPath={loginPathOf('platform')} />
      {/* 平台总开关(PRD 2026-09-24):只给平台超管;平台侧操作员的 `twoFactorOn` 就是总开关本身。强制态下也渲染,给没带验证器的超管留自救出口。 */}
      {op.tenantId === null && op.isSuper && <PlatformTwoFactorSwitch initialEnabled={twoFactorOn} />}
    </div>
  );
}
