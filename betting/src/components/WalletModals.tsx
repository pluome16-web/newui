'use client';
import { useEffect, useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { DepositForm } from '@/components/wallet/DepositForm';
import { WithdrawForm } from '@/components/wallet/WithdrawForm';

// 充值/提现**弹窗**。阶段 2 起,存款与取款有了自己的页面(/wallet/deposit、
// /wallet/withdraw),顶栏与个人中心的按钮都跳页;**弹窗只保留给「游戏中余额不足」**
// —— 跳走会打断牌局。
//
// ⚠️ 表单本体在 `components/wallet/{DepositForm,WithdrawForm}`,**与页面版是同一份**。
// 这里只负责把它塞进 Modal 外壳。谁要在这里另写一套表单,两个入口就会各维护一半,
// 那正是本项目反复吃过的亏(test/memberCenter.test.ts 钉住"只有一份实现")。
export function openWallet(action: 'deposit' | 'withdraw') {
  window.dispatchEvent(new CustomEvent('wallet:open', { detail: action }));
}

export function WalletModals({ fiatCurrencies }: { fiatCurrencies: string[] }) {
  const [modal, setModal] = useState<'deposit' | 'withdraw' | null>(null);

  useEffect(() => {
    const onOpen = (e: Event) => {
      const a = (e as CustomEvent).detail;
      if (a === 'deposit' || a === 'withdraw') setModal(a);
    };
    window.addEventListener('wallet:open', onOpen);
    // 旧深链 /wallet?action=deposit 仍然有效(可能存在于历史链接与站外投放里)
    const dl = new URLSearchParams(window.location.search).get('action');
    if (dl === 'deposit' || dl === 'withdraw') setModal(dl);
    return () => window.removeEventListener('wallet:open', onOpen);
  }, []);

  return (
    <>
      <Modal open={modal === 'deposit'} onClose={() => setModal(null)} title="充值" sheet>
        {modal === 'deposit' && <DepositForm fiatCurrencies={fiatCurrencies} />}
      </Modal>
      <Modal open={modal === 'withdraw'} onClose={() => setModal(null)} title="提现" sheet>
        {modal === 'withdraw' && <WithdrawForm />}
      </Modal>
    </>
  );
}
