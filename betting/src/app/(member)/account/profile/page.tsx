import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { ProfileForm } from '@/components/account/ProfileForm';
import { MemberHeader } from '@/components/aurora/MemberHeader';
import { maskEmail } from '@/lib/passwordResetSpec';
import { tenantById } from '@/lib/tenant';
import { vipEnabled } from '@/lib/vipConfig';

// 个人资料页(阶段 2 新建)。原来是「我的」页上的一个弹窗 —— 改成页面之后,
// 「生日只能填一次」这件事终于有地方讲清楚(弹窗里那行小字太容易被略过)。
export default async function ProfilePage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  // 电脑端头像角标用(与账户总览同一个判据:租户开了 VIP 才画等级)。
  const tenant = await tenantById(user.tenantId);
  const vipLevel = tenant && vipEnabled(tenant) ? user.vipLevel : null;

  return (
    <div className="nfgg-profile-page space-y-2 lg:space-y-4 pc-ac-mem">
      {/* 页头**不许再按屏宽包一层**(2026-09-04,审计 #9 数同类)。原来外面套着
          `hidden lg:block`,而页头里的返回箭头自带 `lg:hidden` —— 两个条件互斥,
          **返回箭头在任何屏宽都不出现**;移动端没有左菜单,这一页因此回不去个人中心。 */}
      <MemberHeader title="个人资料" subtitle="头像、用户名、联系方式与生日" />
      {/* ⚠️ `username` 传的是**展示写法**,不是登录键(2026-08-29)。登录键是小写的 ——
          传它的话,玩家进这一页看到的是 `vip888` 而不是自己写的 `VIP888`,
          而这个值会被原样提交回去:**他什么都没改、只是点了保存,展示写法就没了**。 */}
      <ProfileForm
        username={user.displayName || user.username}
        playerNo={user.playerNo}
        avatarUrl={user.avatarUrl}
        telegram={user.telegram}
        birthday={user.birthday ? user.birthday.toISOString().slice(0, 10) : null}
        birthdaySet={!!user.birthdaySetAt}
        // 电脑端原型「邮箱 · 只读」那一格。取自上面已经读到的 user,脱敏口径与安全中心同一个函数(不另查库)。
        email={maskEmail(user.email)}
        vipLevel={vipLevel}
      />
    </div>
  );
}
