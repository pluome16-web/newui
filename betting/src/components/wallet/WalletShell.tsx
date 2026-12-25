import Link from 'next/link';
import { getUserEvenIfSiteSuspended } from '@/lib/auth';
import { getUserBalances } from '@/lib/ledger';
import { fromMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { prisma } from '@/lib/prisma';
import { MemberHeader } from '@/components/aurora/MemberHeader';
import { WalletBalanceCard } from './WalletBalanceCard';
import { FROZEN_WITHDRAWAL_STATUSES } from '@/lib/withdrawNotice';
import { PcWalletBalance } from '@/components/aurora/pcMember/PcWalletBalance';
import { PcDesktopOnly } from '@/components/aurora/pcMember/PcDesktopOnly';

// 钱包页的共享外壳:**余额卡 + 「充值 / 提现」分段 + 表单**(2026-07-27 用户定)。
//
// ## 为什么分段是两个真链接,而不是页内切换
//
// `/wallet/deposit` 与 `/wallet/withdraw` 已经是对外地址:账户总览的余额卡、个人中心左菜单、
// 顶栏「存款」按钮都指向它们,租户后台配的 Banner 也可能指过去。做成页内 state 的话,
// 这些链接就落不到对应的那一档 —— 与「换厅必须是真实路由跳转」是同一条判据。
//
// 两页共用这一个外壳,所以余额卡与分段只有一份实现;表单本身仍是与弹窗共用的那两份。
//
// 移动端底部「钱包」Tab 现在落在 `/wallet/deposit`,也就是**默认充值那一档**。

const TABS = [
  { href: '/wallet/deposit', label: '充值' },
  { href: '/wallet/withdraw', label: '提现' },
] as const;

function WalletTabs({ active }: { active: '/wallet/deposit' | '/wallet/withdraw' | '/wallet' }) {
  return (
    <nav className="au-chiprow nfgg-wallet-tabs" aria-label="钱包功能">
      {TABS.map((t) => (
        <Link key={t.href} href={t.href} className="au-seg" data-outline="true" data-active={active === t.href}>
          {t.label}
        </Link>
      ))}
      {/* 原型的第三档是已有的真实地址 `/wallet`;桌面保持原两档不动。 */}
      <Link href="/wallet" className="au-seg lg:hidden" data-outline="true" data-active={active === '/wallet'}>记录</Link>
    </nav>
  );
}

async function walletSummary() {
  const user = await getUserEvenIfSiteSuspended();
  if (!user) return null;
  const [balances, pending] = await Promise.all([
    getUserBalances(user.id, user.tenantId),
    prisma.transaction.aggregate({
      where: { userId: user.id, tenantId: user.tenantId, type: 'WITHDRAWAL', status: { in: [...FROZEN_WITHDRAWAL_STATUSES] } },
      _sum: { amount: true },
    }),
  ]);
  const match = balances.find((b) => b.currency === ACCOUNT_CURRENCY) ?? balances[0];
  return {
    display: match ? fromMinorUnits(match.balance, match.currency) : '0.00',
    frozen: pending._sum.amount ? fromMinorUnits(pending._sum.amount, ACCOUNT_CURRENCY) : '0',
  };
}

export async function WalletShell({ active, children, peer }: {
  active: '/wallet/deposit' | '/wallet/withdraw';
  children: React.ReactNode;
  /**
   * 电脑端(≥1024px)并排的**另一栏**(PRD 2026-09-23-pc-nfgg-desktop §-1 第 12 条:充值 / 提现两栏并排,
   * 按访问地址高亮当前栏)。传的仍是那两个共享表单组件本身,不是副本。
   * 表单只经 `PcDesktopOnly` 挂载 —— 手机上不挂、不取数;手机只多一个 display:none 的空外框。
   */
  peer?: React.ReactNode;
}) {
  const user = await getUserEvenIfSiteSuspended();
  if (!user) return null; // 调用页已经 redirect 过,这里只是类型收窄

  const summary = await walletSummary();
  // **只给纯数字,不拼 `$`**(2026-08-30 修)。
  // 改之前这里拼了 `$`,而卡片刷新时走 `/api/wallet`,那边给的是纯数字 ——
  // 于是同一张卡首屏显示 `$20.00 USD`、切个窗口回来(focus 触发刷新)就变成 `20.00 USD`。
  // 玩家看到的就是"一会儿有 $、一会儿没有"。货币符号归卡片一处出,见 WalletBalanceCard。
  const display = summary?.display ?? '0.00';
  const frozen = summary?.frozen ?? '0';

  return (
    <div className="nfgg-wallet-shell space-y-4">
      {/* 标题固定是「钱包」:哪一档由下面的分段表示。两页共用一个名字,
          才对得上移动端底部那个「钱包」Tab —— 点进来标题却写「存款」会让人以为点错了。 */}
      <MemberHeader title="钱包" subtitle="充值、提现与可用余额" />

      <WalletBalanceCard initial={display} pendingWithdrawal={frozen} />
      {/* 电脑端余额卡(原型 .balcard);手机不显示,上面那张电脑端由 wallet.css 藏起来 */}
      <PcWalletBalance initial={display} />

      <WalletTabs active={active} />

      {/* 电脑端两栏:充值恒在左、提现恒在右,所以「另一栏」放在当前栏的哪一侧由 active 决定。
          当前栏 = 下面那块表单面板本身(wallet.css 把它画成原型的 `.card.col.on` 高亮),
          另一栏 = `PcWalletPeer`(外框服务端直出、`hidden lg:block`;表单只在电脑端挂)。 */}
      {active === '/wallet/withdraw' && peer && <PcWalletPeer title="充值">{peer}</PcWalletPeer>}

      <div className="nfgg-wallet-panel glass rounded-3xl p-5 sm:p-6">
        <h3 className="pc-wallet-colh hidden lg:flex">{active === '/wallet/deposit' ? '充值' : '提现'}</h3>
        {children}
      </div>

      {active === '/wallet/deposit' && peer && <PcWalletPeer title="提现">{peer}</PcWalletPeer>}
    </div>
  );
}

/** 电脑端并排的另一栏(原型 `.card.col`,不高亮)。 */
function PcWalletPeer({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="pc-wallet-col hidden lg:block">
      <h3 className="pc-wallet-colh">{title}</h3>
      <PcDesktopOnly>{children}</PcDesktopOnly>
    </div>
  );
}

/** `/wallet` 交易记录在手机上也属于同一钱包外壳;桌面仍保留原页头。 */
export async function MobileWalletRecordHeader() {
  const summary = await walletSummary();
  if (!summary) return null;
  return (
    <div className="nfgg-wallet-shell space-y-4 lg:hidden">
      <MemberHeader title="钱包" subtitle="充值、提现与可用余额" />
      <WalletBalanceCard initial={summary.display} pendingWithdrawal={summary.frozen} />
      <WalletTabs active="/wallet" />
    </div>
  );
}
