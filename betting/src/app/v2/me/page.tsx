import { redirect } from 'next/navigation';
import { requirePlayerUiV2 } from '../gate';
import { signedInEvenIfSuspended } from '../(auth)/signedIn';
import { getUserEvenIfSiteSuspended } from '@/lib/auth';
import { resolveTenant, tenantBrandName, tenantTzOffsetMin } from '@/lib/tenant';
import { vipCenterView } from '@/lib/vipView';
import { xpDisplay } from '@/lib/playerRewardsSpec';
import { v2LoginHref } from '@/lib/v2/nextPath';
import { memberMoneyTotals } from '@/lib/memberMoneyTotals';
import { playerRewardCredits } from '@/lib/playerRewardCredits';
import {
  V2_ME_PERIODS, V2_ME_REWARDS_FAILED, v2JoinDay, v2JoinNote, v2MePeriodWindow, v2MeRewards, v2MeVip,
  type V2MePeriod, type V2MeProfit, type V2MeRewards, type V2MeVip,
} from '@/components/v2/pages/me/meView';
import { MePage } from '@/components/v2/pages/me/MePage';
import '@/components/v2/pages/me/me.css';

export const dynamic = 'force-dynamic';
// 不写 metadata:标签页标题沿用根布局 `generateMetadata` → `playerSiteMeta(本租户品牌名)`(X9 #32 · D-706,与首页 / 大厅同一份)。

const ME = '/v2/me';

// /v2 个人中心(P4;设计稿 me 视图 + 宽屏 `pcProfile()`)。第一句调开关闸(理由见 `../gate.ts`)。
//
// **需登录,服务端判**:与外壳同一口径 `signedInEvenIfSuspended`(会话租户 = 本域名租户;停用账号 = 未登录;
// **本站停用时照样打得开**:这页只读,退出登录与去提款的入口都在这里),
// 不在这里另写一份。未登录 → `/v2/login?next=%2Fv2%2Fme`。底栏「我的」的未登录跳转只是省一跳,不能代替这道闸。
//
// 取数(都只读):用户名 `displayName || username`(旧「我的」同一取法)· 加入天数按租户时区服务端算整句 ·
// VIP 等级与升级进度走 VIP 中心 `vipCenterView`(取不到 → VIP 卡不画,写服务端日志)。余额用外壳布局已取的那一份
//(`useV2Surfaces().member.balance`),刷新走 `v2Wallet`。
export default async function V2MePage() {
  await requirePlayerUiV2();
  if (!(await signedInEvenIfSuspended())) redirect(v2LoginHref(ME));
  const [user, tenant] = await Promise.all([getUserEvenIfSiteSuspended(), resolveTenant()]);
  // 「是不是本域名租户的会话」只由 signedInEvenIfSuspended 判(上一行);这里只为收窄类型(两次之间会话被删的极端情况同样去登录)。
  if (!user || !tenant) redirect(v2LoginHref(ME));

  const now = new Date();
  const joinNote = v2JoinNote(tenantBrandName(tenant), v2JoinDay(user.createdAt, now, tenantTzOffsetMin(tenant)));

  let vip: V2MeVip | null = null;
  try {
    const view = await vipCenterView(tenant, user);
    if (view.enabled) {
      const tier = view.tiers.find((t) => t.level === view.level) ?? view.tiers[0];
      vip = v2MeVip({
        level: view.level,
        xpCents: view.xpCents,
        currentThresholdCents: tier?.xpThresholdCents ?? 0n,
        nextTier: view.nextTier,
        toNextXpCents: view.toNextXpCents,
        xpDisplay,
      });
    }
  } catch (e) {
    console.error('[playerUiV2] 个人中心取 VIP 进度失败,VIP 卡不画', e);
  }

  // 数据概览「实际盈亏」三个周期(D-680 选 B):玩家端「我的数据」的唯一口径 `memberMoneyTotals(...).netCents`,
  // 窗口按租户时区切日(`v2MePeriodWindow`)。三格在服务端一次取齐,切周期只在浏览器里换显示,不新增接口;
  // 「刷新」走 router.refresh() 重跑这里。单个周期取数失败 → 那一格显示「—」,写服务端日志,不编数。
  // 「返水返佣」「彩金优惠」六格(PRD 2026-12-21-v2-me-two-columns,D-712 / D-715):`playerRewardCredits` 一条聚合查询取齐两列三期,
  // 与实际盈亏**同一个 now、同一组窗口**(下面的 `windows`)。取数失败 → 两列六格「—」+ 服务端日志,不编数、不显示 0。
  // 勘误(2026-12-21,X16):P4 原写这六格「没有现成口径,等 PO 定,页面上保持「—」」—— PO 已定(D-712),已接真实数字。
  const tz = tenantTzOffsetMin(tenant);
  const windows = Object.fromEntries(V2_ME_PERIODS.map((p) => [p, v2MePeriodWindow(p, now, tz)])) as Record<V2MePeriod, { gte: Date; lt: Date }>;
  const [profit, rewards] = await Promise.all([
    Promise.all(V2_ME_PERIODS.map(async (p) => {
      try {
        const t = await memberMoneyTotals(tenant, user.id, windows[p]);
        return [p, t.netCents.toString()] as const;
      } catch (e) {
        console.error(`[playerUiV2] 个人中心取「实际盈亏 · ${p}」失败,该格显示「—」`, e);
        return [p, null] as const;
      }
    })).then((rows) => Object.fromEntries(rows) as V2MeProfit),
    playerRewardCredits(tenant, user.id, windows).then(v2MeRewards, (e: unknown): V2MeRewards => {
      console.error(`[playerUiV2] 个人中心取「返水返佣 / 彩金优惠 · ${V2_ME_PERIODS.join(' / ')}」失败,两列六格显示「—」`, e);
      return V2_ME_REWARDS_FAILED;
    }),
  ]);

  return <MePage name={user.displayName || user.username} joinNote={joinNote} vip={vip} profit={profit} rewards={rewards} />;
}
