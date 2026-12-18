import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { FIAT_DEPOSIT_CURRENCIES } from '@/lib/money';
import { DepositForm } from '@/components/wallet/DepositForm';
import { WithdrawForm } from '@/components/wallet/WithdrawForm';
import { WalletShell } from '@/components/wallet/WalletShell';
import { WithdrawCooldownNotice } from '../WithdrawCooldownNotice';

// 钱包页 · 充值档(**移动端底部「钱包」Tab 的落点** —— 2026-07-27 用户定:
// 钱包按钮进来要看到资产,并且默认停在充值上)。
// 余额卡与「充值/提现」分段在 WalletShell 里;表单与「游戏中余额不足」的弹窗共用同一份组件。
//
// 电脑端(≥1024px)两栏并排(PRD 2026-09-23-pc-nfgg-desktop §-1 第 12 条):`peer` 是右栏的提现表单
// (连同冷静期提示,与提现页同一份),只在电脑端挂载。手机只有充值这一份,与原来一样。
export default async function DepositPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  return (
    <WalletShell
      active="/wallet/deposit"
      peer={<><WithdrawCooldownNotice user={user} /><WithdrawForm /></>}
    >
      <DepositForm fiatCurrencies={FIAT_DEPOSIT_CURRENCIES} />
    </WalletShell>
  );
}
