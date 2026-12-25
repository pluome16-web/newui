import { redirect } from 'next/navigation';
import { getUserEvenIfSiteSuspended } from '@/lib/auth';
import { FIAT_DEPOSIT_CURRENCIES } from '@/lib/money';
import { WithdrawForm } from '@/components/wallet/WithdrawForm';
import { DepositForm } from '@/components/wallet/DepositForm';
import { WalletShell } from '@/components/wallet/WalletShell';
import { WithdrawCooldownNotice } from '../WithdrawCooldownNotice';

// 钱包页 · 提现档。与充值档共用同一个外壳(余额卡 + 分段),表单与弹窗共用同一份组件。
// 冷静期提示(2026-08-05)搬进了 `WithdrawCooldownNotice`,输出与原来逐字相同 ——
// 电脑端充值页右栏也要渲染它,两页必须是同一份。
//
// 电脑端(≥1024px)两栏并排(PRD 2026-09-23-pc-nfgg-desktop §-1 第 12 条):`peer` 是左栏的充值表单,
// 仍是那一份共享组件,只在电脑端挂载(见 WalletShell)。手机只有提现这一份,与原来一样。
export default async function WithdrawPage() {
  const user = await getUserEvenIfSiteSuspended();
  if (!user) redirect('/login');

  return (
    <WalletShell active="/wallet/withdraw" peer={<DepositForm fiatCurrencies={FIAT_DEPOSIT_CURRENCIES} />}>
      <WithdrawCooldownNotice user={user} />
      <WithdrawForm />
    </WalletShell>
  );
}
