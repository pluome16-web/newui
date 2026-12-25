import { redirect } from 'next/navigation';
import { getCurrentUser, isSignedInOnSuspendedSite } from '@/lib/auth';
import { resolveTenant, tenantById } from '@/lib/tenant';
import { checkinEnabled } from '@/lib/checkinConfig';
import { vipEnabled } from '@/lib/vipConfig';
import { minigameEnabled } from '@/lib/minigameConfig';
import { memberBadges } from '@/lib/memberBadges';
import { formatUsdCents } from '@/lib/money';
import { PromoShell } from '@/components/aurora/PromoNav';
import type { PromoBadgeView } from '@/components/aurora/promoRoutes';

// 优惠中心的**共享外壳**(路由分组 `(promo)`,PRD `docs/prd/2026-09-11-promo-hub.md`)。
// 活动 / 签到 / 返水 / VIP / 奖金五页共用;分组名不进 URL,五个地址一字未改。
//
// 与个人中心外壳的两处不同,都是有意的:
//   · **未登录也渲染外框** —— 活动页本来就给未登录看,其余四页在页内给登录引导,
//     标签栏不能跟着消失(否则玩家连「这里还有什么」都看不到);
//   · **没有返回箭头** —— 这是底部 Tab 直达的一级页,不是「我的」的子页。
export default async function PromoLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser().catch(() => null);
  // 本站停用、玩家已登录:这一组都不开放,而各页对「没登录」的说法是请他登录 —— 送去钱包页看停用横幅。
  if (!user && (await isSignedInOnSuspendedSite())) redirect('/wallet');
  // 租户来源只有两条合法渠道:登录用会话,未登录用 Host(multi-tenant-isolation)。
  const tenant = user ? await tenantById(user.tenantId) : await resolveTenant();

  // 两个开关与各自页面的「暂未开放」读的是同一个函数:标签与页面不会一个说开一个说关。
  const flags = {
    checkinEnabled: checkinEnabled(tenant?.config ?? null),
    vipEnabled: vipEnabled(tenant),
    // 与游戏页兜底、下注拒绝读同一个开关函数(`minigameConfig`)。
    luckywheelEnabled: minigameEnabled(tenant?.config ?? null, 'luckywheel'),
    chohanEnabled: minigameEnabled(tenant?.config ?? null, 'chohan'),
  };

  // 角标只取数、不算口径:三个数都来自 `memberBadges`(与原来个人中心菜单同一份)。
  // 取不到就不挂角标,页面照常。BigInt 不能跨服务端/客户端边界,这里就转成展示字符串。
  let badges: PromoBadgeView | null = null;
  if (user && tenant) {
    const b = await memberBadges(tenant, user.id).catch(() => null);
    if (b) {
      badges = {
        checkinAvailable: b.checkinEnabled && b.checkinAvailable,
        rebateClaimable: b.rebateClaimableCents > 0n ? formatUsdCents(b.rebateClaimableCents) : null,
        lockedBonus: b.lockedBonusCents > 0n ? formatUsdCents(b.lockedBonusCents) : null,
      };
    }
  }

  return <PromoShell flags={flags} badges={badges} loggedIn={!!user}>{children}</PromoShell>;
}
