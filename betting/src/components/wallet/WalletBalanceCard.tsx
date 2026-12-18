'use client';
import { useCallback, useEffect, useState } from 'react';
import { formatUsd } from '@/lib/money';
import { FROZEN_WITHDRAWAL_LABEL } from '@/lib/withdrawNotice';
import { ArrowUpOutlined, ReloadOutlined, WalletOutlined } from '@/components/ui/icons';

// 钱包页顶部的余额卡。
//
// **必须是客户端组件**:充值/提现成功后页面并不重新请求服务端渲染,
// 服务端算好的余额会停在旧数字上 —— 玩家刚充完值看到没变,第一反应是"没到账"。
// 所以这里跟顶栏余额胶囊同一套刷新通道:`wallet:changed` 事件 + 回到前台(focus)。
//
// 移动端更要紧:2026-07-27 起「我的」与钱包页不渲染顶栏,那个会自动刷新的余额胶囊
// 在这些页面里根本不在 —— 这张卡是移动端唯一能看到余额的地方。
export function WalletBalanceCard({ initial, pendingWithdrawal }: {
  /**
   * **纯数字字符串**(如 `20.00`),不带货币符号 —— `$` 由本组件出。
   *
   * 2026-08-30 的教训:此前服务端首屏拼了 `$`、而刷新走的 `/api/wallet` 给纯数字,
   * 同一张卡在「首屏」与「切窗口回来之后」显示成两种样子(`$20.00 USD` / `20.00 USD`)。
   * 两处代码单看都对 —— 错在**同一个数字的格式化散在两个地方**。
   * 现在契约明确:喂进来的一律是纯数字,这里是唯一决定它长什么样的地方。
   */
  initial: string;
  /** 冻结中的提现(审核中 + 打款中,口径见 `FROZEN_WITHDRAWAL_STATUSES`)。**纯数字字符串**,`$` 由本组件出。为 '0' 时不显示 */
  pendingWithdrawal: string;
}) {
  const [balance, setBalance] = useState(initial);
  const [pending, setPending] = useState(pendingWithdrawal);
  const [spinning, setSpinning] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/wallet', { cache: 'no-store' });
      const json = await res.json();
      if (json.ok) {
        setBalance(json.data.display as string);
        setPending((json.data.pendingWithdrawal as string) ?? '0');
      }
    } catch { /* 保留上次已知余额,不要闪成 0 */ }
  }, []);

  useEffect(() => {
    const onChanged = () => { refresh(); };
    window.addEventListener('wallet:changed', onChanged);
    window.addEventListener('focus', onChanged);
    return () => {
      window.removeEventListener('wallet:changed', onChanged);
      window.removeEventListener('focus', onChanged);
    };
  }, [refresh]);

  return (
    <div className="nfgg-wallet-balance-card glass relative overflow-hidden rounded-3xl p-5 sm:p-6">
      <div aria-hidden className="pointer-events-none absolute -right-10 -top-16 h-52 w-52 rounded-full opacity-60"
        style={{ background: 'var(--au-promo)', filter: 'blur(30px)' }} />
      <div className="relative">
        <div className="nfgg-wallet-balance-cap flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--au-sub)' }}>
          <span className="hidden lg:inline"><WalletOutlined style={{ color: 'var(--au-tag)' }} /></span>
          <span className="lg:hidden">可用余额 · USD</span>
          <span className="hidden lg:inline">可用余额</span>
          <button
            type="button"
            aria-label="刷新余额"
            className="ml-1 hidden transition-transform lg:inline-flex"
            style={{ transform: spinning ? 'rotate(180deg)' : undefined }}
            onClick={async () => { setSpinning(true); await refresh(); setSpinning(false); }}
          >
            <ReloadOutlined />
          </button>
        </div>
        <div className="nfgg-wallet-balance-value mt-1.5 flex items-baseline gap-2">
          {/* 格式化在这里做,不在数据源里做 —— 两个数据源(服务端首屏 / `/api/wallet`)
              都只给纯数字,所以不管从哪条路来,显示都一样。口径单源见 `money.formatUsd`。 */}
          <span className="font-mono text-4xl font-extrabold tabular-nums sm:text-5xl" style={{ color: 'var(--au-ink)' }}>{formatUsd(balance)}</span>
          <span className="hidden text-sm lg:inline" style={{ color: 'var(--au-sub)' }}>USD</span>
        </div>
        {Number(pending) > 0 && (
          <span className="nfgg-wallet-pending mt-2.5 inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium"
            style={{ background: 'color-mix(in srgb, var(--au-tag) 14%, transparent)', color: 'var(--au-tag)' }}>
            {/* 金额同样走 `formatUsd`(2026-08-31 盘点 #14)—— 上面那句注释说的「符号由本组件出」
                指的是整张卡,而这一行当初漏了:大数字显示 `$8,205.30`、这一行显示 `20.00 USD`,
                同一张卡两种写法。守卫只禁「自己拼 $」,禁不了「漏加」,所以它一直没红。
                标题也走共享常量:这一行含 PROCESSING,再叫「审核中」就与交易记录页的「打款中」打架。 */}
            <span className="hidden lg:inline"><ArrowUpOutlined /></span>
            {FROZEN_WITHDRAWAL_LABEL} {formatUsd(pending)} <span className="hidden lg:inline">USD(已冻结)</span>
          </span>
        )}
      </div>
    </div>
  );
}
