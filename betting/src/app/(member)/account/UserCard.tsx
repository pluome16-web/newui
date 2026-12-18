import Link from 'next/link';
import { ArrowDownOutlined, ArrowUpOutlined } from '@/components/ui/icons';
import { Avatar } from '@/components/ui/Avatar';
import { PlayerNo, VipBadge } from '@/components/ui/PlayerIdentity';
import { CopyButton } from '@/components/ui/CopyButton';
import { formatUsd } from '@/lib/money';

// NFGG 手机「我的」身份卡:真实头像(无头像回退首字母)、编号、VIP、余额与存取款动作。
// 个人资料编辑仍由下方分组列表进入 `/account/profile`,不在首卡重复放第二个入口。
export function UserCard({ username, playerNo, avatarUrl, vipLabel, balance }: {
  username: string;
  /**
   * 玩家编号(10 位,2026-08-29)。**玩家报给客服的就是它** ——
   * 摆在这里是因为他得先看得到,才报得出来。
   *
   * `null` = 存量账号还没回填(见 `playerNoSpec` 的说明)。**这时整行不渲染** ——
   * 显示一个「编号:—」只会让玩家去问客服「我的编号为什么是空的」,
   * 而那件事他既不需要知道、也帮不上忙。
   */
  playerNo: string | null;
  avatarUrl: string | null;
  vipLabel: string | null;
  balance: string;
}) {
  return (
    <section className="nfgg-account-hero glass">
      <div className="nfgg-account-identity">
        <Avatar avatarUrl={avatarUrl} initial={username.slice(0, 1).toUpperCase()} size={52} />

        <div className="min-w-0 flex-1">
          <p className="truncate text-[17px] font-extrabold" style={{ color: 'var(--au-ink)' }}>{username}</p>
          <div className="mt-0.5 flex min-w-0 items-center gap-1.5">
            <PlayerNo value={playerNo} />
            {playerNo && <CopyButton value={playerNo} label="复制" className="!px-1.5 !py-0.5 !text-[9px]" />}
          </div>
        </div>
        <div className="shrink-0">
          <VipBadge label={vipLabel} href="/vip" />
        </div>
      </div>

      <div className="nfgg-account-balance">
        <div className="min-w-0 flex-1">
          <small>可用余额 · USD</small>
          <b>{formatUsd(balance)}</b>
        </div>
        <div className="flex shrink-0 gap-2">
          <Link href="/wallet/deposit" className="au-btn nfgg-account-money-action"><ArrowDownOutlined /> 存款</Link>
          <Link href="/wallet/withdraw" className="au-ghost nfgg-account-money-action"><ArrowUpOutlined /> 取款</Link>
        </div>
      </div>
    </section>
  );
}
