import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { tenantById } from '@/lib/tenant';
import { AddressBookManager } from '@/components/wallet/AddressBookManager';
import { MemberHeader } from '@/components/aurora/MemberHeader';
import { withdrawalConfig } from '@/lib/withdrawals';

// 收款地址页(阶段 2 新建)。这套能力早就做好了,但一直**只存在于提现弹窗内部** ——
// 玩家不发起一次提现就找不到它;开了白名单的租户想提前绑地址完全无路可走。
export default async function AddressesPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  const tenant = await tenantById(user.tenantId);
  const wd = withdrawalConfig(tenant);

  return (
    <div className="space-y-4">
      {/* 页头**不许再按屏宽包一层**(2026-09-04,审计 #9 数同类)。原来外面套着
          `hidden lg:block`,而页头里的返回箭头自带 `lg:hidden` —— 两个条件互斥,
          **返回箭头在任何屏宽都不出现**;移动端没有左菜单,这一页因此回不去个人中心。 */}
      <MemberHeader title="收款地址" subtitle="提现用的链上地址簿,提前绑好、提现时直接选" />
      <AddressBookManager
        whitelistOnly={wd.whitelistOnly}
        cooldownHours={wd.addressCooldownHours}
        requirePaymentPassword={wd.requirePaymentPassword}
        paymentPasswordSet={!!user.paymentPasswordHash}
      />
    </div>
  );
}
