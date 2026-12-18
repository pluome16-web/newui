'use client';
import { useCallback, useEffect, useState } from 'react';
import { formatUsd, formatUsdCents, ACCOUNT_CURRENCY } from '@/lib/money';
import { useMemberShellData } from './MemberShellContext';

// 钱包页电脑端余额卡(原型 NFGG-PC-钱包 `.balcard`):可用余额 + 刷新 + 锁定奖金 / 可领返水 / 账户币种。
//
// 手机仍是 `WalletBalanceCard`(电脑端由 wallet.css 藏起来);本卡只在 ≥1024px 显示(`hidden lg:flex`)。
// 取数口径与 `WalletBalanceCard` 完全相同:首屏吃服务端给的**纯数字**,刷新走 `/api/wallet`,
// `$` 与千分位只由 `formatUsd` 出(见 WalletBalanceCard 顶部 2026-08-30 那条)。
// 锁定奖金 / 可领返水来自个人中心外壳已经取好的 `memberBadges`(见 MemberShellContext),本卡不另查。
//
// 刷新监听**只在电脑端挂** —— 手机上这张卡是 display:none,不许它在后台跟着 focus 一起打接口。
export function PcWalletBalance({ initial }: { initial: string }) {
  const shell = useMemberShellData();
  const [balance, setBalance] = useState(initial);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/wallet', { cache: 'no-store' });
      const json = await res.json();
      if (json.ok) setBalance(json.data.display as string);
    } catch { /* 保留上次已知余额,不要闪成 0 */ }
  }, []);

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChanged = () => { if (mq.matches) refresh(); };
    window.addEventListener('wallet:changed', onChanged);
    window.addEventListener('focus', onChanged);
    return () => {
      window.removeEventListener('wallet:changed', onChanged);
      window.removeEventListener('focus', onChanged);
    };
  }, [refresh]);

  return (
    <div className="pc-balcard hidden lg:flex">
      <div className="pc-balcard-bl">
        <small>可用余额</small>
        <b>{formatUsd(balance)}</b>
      </div>
      <button type="button" className="pc-balcard-rf" disabled={busy}
        onClick={async () => { setBusy(true); await refresh(); setBusy(false); }}>
        {/* 原型用字符「↻」而不是线条图标(PO 2026-09-23:电脑端小图标照原型) */}
        <span className={busy ? 'inline-block animate-spin' : undefined} aria-hidden>↻</span> 刷新余额
      </button>
      <div className="pc-balcard-meta">
        <div>
          <small>锁定奖金（打码中）</small>
          {shell ? <b>{formatUsdCents(shell.lockedBonusCents)}</b> : <span className="pc-soon">正在接入</span>}
        </div>
        <div>
          <small>可领取返水</small>
          {shell ? <b>{formatUsdCents(shell.rebateClaimableCents)}</b> : <span className="pc-soon">正在接入</span>}
        </div>
        <div><small>账户币种</small><b>{ACCOUNT_CURRENCY}</b></div>
      </div>
    </div>
  );
}
