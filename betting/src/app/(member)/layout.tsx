import { getUserEvenIfSiteSuspended } from '@/lib/auth';
import { tenantById } from '@/lib/tenant';
import { getUserBalances } from '@/lib/ledger';
import { fromMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { getVipTiers, tierAt, vipEnabled } from '@/lib/vipConfig';
import { memberBadges } from '@/lib/memberBadges';
import { referralEntryVisible } from '@/lib/referralConfig';
import { MemberMenu, type MemberBadgeView } from '@/components/aurora/MemberMenu';
import { MemberShellProvider, type MemberShellData } from '@/components/aurora/pcMember/MemberShellContext';

// 个人中心的**共享外壳**(路由分组 `(member)`)。
//
// 用路由分组的关键理由:`/account` `/wallet` `/bonus` `/vip` … 这些是**平级路由**,
// 套进分组后它们共用这一个左菜单,而 **URL 一个字都不变** —— 租户后台配的 Banner
// 跳转链接存在数据库里,改地址等于让运营逐条去更新,还得留一堆重定向兜底。
//
// 桌面:左菜单 + 右内容。移动:不渲染左菜单(屏太窄),返回箭头由各页的 `MemberHeader`
// 渲染在大标题**同一行**(2026-07-26 用户定:原来单独占一行,页名连着出现两次)。
// `/account` 自己在页内渲染分组列表,不给返回箭头(返回无处可去)。
export default async function MemberLayout({ children }: { children: React.ReactNode }) {
  const user = await getUserEvenIfSiteSuspended();

  // 未登录:不渲染菜单外壳,交给各页自己的登录引导(它们本来就有)。
  if (!user) return <>{children}</>;

  const tenant = await tenantById(user.tenantId);
  const [balances, badges] = await Promise.all([
    getUserBalances(user.id, user.tenantId),
    tenant ? memberBadges(tenant, user.id) : Promise.resolve(null),
  ]);
  const match = balances.find((b) => b.currency === ACCOUNT_CURRENCY) ?? balances[0];
  // **只给纯数字** —— 货币符号与千分位归 `MemberMenu`(与钱包大卡同一条契约)。
  const balance = match ? fromMinorUnits(match.balance, match.currency) : '0.00';

  const vipLabel = tenant && vipEnabled(tenant)
    ? `VIP${user.vipLevel} · ${tierAt(getVipTiers(tenant), user.vipLevel).name.split(' ')[0]}`
    : null;

  // 菜单角标只剩站内信未读:返水 / 奖金 / 签到三项 2026-09-11 搬去了优惠中心,角标跟着走
  // (优惠中心外框 `(promo)/layout.tsx` 读的是同一个 `memberBadges`)。
  const view: MemberBadgeView = {
    unreadMessages: badges?.unreadMessages ?? 0,
    // 从没配过推广计划的站点不显示「推广返佣」(返佣盘点 #2;判定单源,与头像下拉同一个函数)
    referralVisible: referralEntryVisible(tenant),
  };

  const displayName = user.displayName || user.username;

  // 电脑端钱包余额卡要的「锁定奖金 / 可领返水」就在上面这份 `memberBadges` 里,经 context 往下给,
  // 不让页面再查一遍(PRD 2026-09-23-pc-nfgg-desktop 修订:不新增查询)。只给纯整数串(分)。
  const shellData: MemberShellData | null = badges
    ? { lockedBonusCents: badges.lockedBonusCents.toString(), rebateClaimableCents: badges.rebateClaimableCents.toString() }
    : null;

  return (
    <div className="flex w-full items-start gap-4">
      <MemberMenu
        username={displayName}
        initial={displayName.slice(0, 1).toUpperCase()}
        playerNo={user.playerNo}
        avatarUrl={user.avatarUrl}
        vipLabel={vipLabel}
        vipLevel={vipLabel ? user.vipLevel : null}
        balance={balance}
        badges={view}
      />
      <div className="min-w-0 flex-1">
        <MemberShellProvider value={shellData}>{children}</MemberShellProvider>
      </div>
    </div>
  );
}
