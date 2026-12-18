import 'server-only';
import type { Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { rebateOverview } from './rebateClaim';
import { canClaimRebate } from './rebateClaimSpec';
import { vipCenterView } from './vipView';
import { getCheckinStatus } from './checkin';
import { rebateEmptyReason, checkinEmptyReason, vipDisabledReason, vipGrantsEmptyReason, type EmptyReason } from './playerRewardsSpec';
import { vipRewardHistory, type VipRewardHistoryRow } from './vipRewardHistory';

// 后台 360 抽屉「奖励」分块的取数(2026-09-05,审计 #7)。
//
// ── 这个文件唯一被允许做的两件事 ───────────────────────────────────────────
//   ① **确认这个玩家属于这个租户**(下面那一次 findFirst,本文件仅有的一次 prisma 调用);
//   ② **调玩家自己看的那几个读函数,把结果原样端上来**(2026-09-05 起是四个:
//      返水 / VIP 规则 / 签到 / **礼金发放流水**)。
//
// **不许在这里重算任何一个数。** 运营/客服看到的必须和玩家页上逐位相同 ——
// 后台照谓词再拼一遍的形态是「后台写着 4 款、玩家页空着」,而两边代码单看都对
// (2026-08-16 实撞;规范:admin-design.md「后台显示『玩家看不看得到』时,数必须与玩家端同源」)。
// `test/playerRewardsPanel.test.ts` 两个方向都钉着:三个调用各一条,
// 外加「本文件不许出现这三条链自己的表/口径」——把其中任一处换成后台自己 aggregate 就会红。
//
// ⚠️ `getCheckinStatus` 只按主键查 User(它是玩家侧接口,租户由会话保证)。
// 后台没有那层保证,所以租户作用域必须由**本文件**在调它之前先钉死 —— 这也是
// 上面那次 findFirst 不能省的原因:省掉它,平台侧操作员就能拿别的租户的 userId 读到数据。

export interface PlayerRewardsView {
  rebate: {
    totalCents: bigint;
    claimedCents: bigint;
    claimableCents: bigint;
    minClaimCents: bigint;
    /** 玩家此刻点不点得动「领取」——客服被问「为什么按钮是灰的」时看这一格。 */
    canClaim: boolean;
    /** 返水开关关 = 只停新计提,**不没收**已挣到的(审计 #4;开关按 PRD D-1 是返水自己那个)。 */
    accrualStopped: boolean;
    /** 次日场馆「今日打码」与阶梯比例的取数状态(返水第二期 PRD §3.8):抽屉显式要了实时数,
     *  所以这里只会是 `ok` 或 `failed`;`failed` 时那两格写「取数失败」,绝不写 $0 / 0%。 */
    liveStatus: 'ok' | 'skipped' | 'failed';
    /** 返水比例表(玩家返水中心那张三层表,摊平成一列,**原样照抄**)。 */
    rates: {
      categoryKey: string; categoryLabel: string;
      venueKey: string; venueName: string; ruleLabel: string;
      priced: boolean; mode: string; pricing: string;
      myRateBps: number | null; todayTurnoverCents: bigint | null;
    }[];
    empty: EmptyReason | null;
  };
  vip:
    | { enabled: false; empty: EmptyReason }
    | {
        enabled: true;
        level: number;
        levelName: string | null;
        xpCents: bigint;
        nextTier: { level: number; name: string; xpThresholdCents: bigint } | null;
        toNextXpCents: bigint | null;
        /** 当前档位的四种礼金金额 + 各自的打码倍数与有效期 —— 「我的月礼金为什么是这个数」。 */
        gifts: { key: string; label: string; amountCents: bigint; wagerX: number; expiryDays: number }[];
        stipend: { weeklyStipendDay: number; monthlyStipendDay: number; birthdayMinSetDays: number; weeklyEnabled: boolean; monthlyEnabled: boolean };
        /**
         * 周/月礼金的双门槛(2026-09-05):本周期经验 ≥ X **或** 到账充值 ≥ Y,任一即发;0 = 那条不启用。
         * 「没到账」最常见的原因就是两条都没过。**值取自 `vipCenterView.tiers`** —— 玩家 VIP 页画的
         * 是同一张表,所以两边逐位相同;说法在 `playerRewardsSpec.stipendGateText`,也只有一份。
         */
        stipendGate: {
          weekly: { xpThresholdCents: bigint; depositCents: bigint };
          monthly: { xpThresholdCents: bigint; depositCents: bigint };
        };
      };
  /**
   * **已发放的礼金流水**(T14,2026-09-05)—— 与玩家 VIP 中心「礼金记录」同一个函数出的数。
   * 客服要的三个答案都在这里:发了没(哪天/哪档/多少钱)· 打码走到哪 · 转没转成可提现。
   *
   * ⚠️ 它**不挂在 `vip` 底下**:VIP 关掉只停新发放,**不没收已发的**(与审计 #4 同源),
   * 挂进去的话租户一关 VIP,客服就查不到他上个月那笔月礼金了。
   */
  grants: { rows: VipRewardHistoryRow[]; empty: EmptyReason | null };
  checkin: {
    streak: number;
    nextDay: number;
    canClaim: boolean;
    schedule: { day: number; amount: string; claimed: boolean; isNext: boolean }[];
    empty: EmptyReason | null;
  };
}

const GIFT_LABEL = [
  { key: 'levelUp', label: '升级礼金', amount: 'levelUpCents' },
  { key: 'weekly', label: '周礼金', amount: 'weeklyCents' },
  { key: 'monthly', label: '月礼金', amount: 'monthlyCents' },
  { key: 'birthday', label: '生日礼金', amount: 'birthdayCents' },
] as const;

export async function playerRewardsView(tenant: Tenant, userId: string, now = new Date()): Promise<PlayerRewardsView | null> {
  // 租户作用域:唯一的一次查询,也是唯一能挡住跨租户读的地方。
  const user = await prisma.user.findFirst({
    where: { id: userId, tenantId: tenant.id },
    select: { id: true, vipLevel: true, vipXp: true },
  });
  if (!user) return null;

  const [ov, vip, checkin, grantRows] = await Promise.all([
    rebateOverview(tenant, user.id),
    // 显式要次日场馆的实时数(返水第二期 PRD §3.6):客服要照着「今日打码」跟玩家说话,
    // 不要的话次日场馆那一格是空的(视图默认不算,VIP 页与 AI 客服走的就是默认)。
    vipCenterView(tenant, user, { liveTurnover: true }),
    getCheckinStatus(user.id, tenant.config, now),
    // 玩家 `/api/vip/rewards` 调的是**同一个函数** —— 客服照着这一块念的每一个数,
    // 玩家自己在 VIP 中心也看得到同样的值(T14)。
    vipRewardHistory({ tenantId: tenant.id, userId: user.id }),
  ]);

  // 返水费率**逐行照抄玩家那份三层表**(2026-09-07 战役 T07):一级类别 → 场馆行 → 费率。
  // 抽屉里摊平成一列,但**每一行都带着它属于哪个一级** —— 客服念的时候要说得出
  // 「你在电子 · PP 那一档是 0.5%」,只报场馆名的话玩家对不上自己在哪个厅打的。
  //
  // ⚠️ **一个数都不许在这里算**:费率、当前档、今日已打全部原样取自 `vipCenterView`。
  // 后台自己解析一遍配置的形态是同一个玩家在两个页面上看到两个数(`test/playerRewardsPanel`
  // ② 的禁用符号名单钉着这件事,新模型的取值函数已经加进那份名单)。
  //
  // **VIP 关不关都有这一份**:PRD D-1 之后返水与 VIP 总开关脱钩,
  // 拿 `vip.enabled` 当门的话,VIP 关着的租户在抽屉里一行费率都没有,而计提照跑。
  const rates = vip.rebateCategories.flatMap((c) => c.venues.map((v) => ({
    categoryKey: c.categoryKey, categoryLabel: c.categoryLabel,
    venueKey: v.venueKey, venueName: v.venueName, ruleLabel: v.ruleLabel,
    priced: v.priced, mode: v.mode, pricing: v.pricing,
    myRateBps: v.myRateBps, todayTurnoverCents: v.todayTurnoverCents,
  })));

  const tier = vip.enabled ? vip.tiers.find((t) => t.level === vip.level) ?? null : null;

  // 空态要说得出「是没到档,还是这一档本来就没配礼金」——两者去的页面不同。
  // 这个和是**从上面那份 view 里加出来的**,不是回头再解析一遍配置(那就是后台重算了)。
  const giftTotalCents = tier ? tier.levelUpCents + tier.weeklyCents + tier.monthlyCents + tier.birthdayCents : 0n;

  return {
    rebate: {
      totalCents: ov.totalCents,
      claimedCents: ov.claimedCents,
      claimableCents: ov.claimableCents,
      minClaimCents: ov.minClaimCents,
      // 与玩家接口同一个纯判定(门槛配成 0 时 `0 >= 0` 为真那条边界,审计 #11)。
      canClaim: canClaimRebate(ov.claimableCents, ov.minClaimCents),
      // 「已停止计提」跟着**返水自己的开关**走(PRD D-1,战役 T04/T07)。
      // 原来读的是 VIP 开关 —— 那之后抽屉会在「VIP 关 + 返水开」时对客服说「不再产生新的返水」,
      // 而计提照跑;玩家页那一侧 T04 已经改过了,这里是漏下的另一半。
      accrualStopped: vip.rebateAccrualStopped,
      liveStatus: vip.rebateLiveStatus,
      rates,
      empty: rebateEmptyReason({ totalCents: ov.totalCents, accrualStopped: vip.rebateAccrualStopped, rateRowCount: rates.length }),
    },
    vip: vip.enabled
      ? {
        enabled: true,
        level: vip.level,
        levelName: tier?.name ?? null,
        xpCents: vip.xpCents,
        nextTier: vip.nextTier,
        toNextXpCents: vip.toNextXpCents,
        gifts: GIFT_LABEL.map((g) => ({
          key: g.key,
          label: g.label,
          amountCents: tier ? tier[g.amount] : 0n,
          wagerX: vip.rewardWager[g.key].wagerX,
          expiryDays: vip.rewardWager[g.key].expiryDays,
        })),
        stipend: vip.stipend,
        stipendGate: {
          weekly: { xpThresholdCents: tier?.weeklyXpThresholdCents ?? 0n, depositCents: tier?.weeklyDepositCents ?? 0n },
          monthly: { xpThresholdCents: tier?.monthlyXpThresholdCents ?? 0n, depositCents: tier?.monthlyDepositCents ?? 0n },
        },
      }
      : { enabled: false, empty: vipDisabledReason() },
    grants: {
      rows: grantRows,
      empty: vipGrantsEmptyReason({ rowCount: grantRows.length, vipEnabled: vip.enabled, tierGiftTotalCents: giftTotalCents }),
    },
    checkin: {
      streak: checkin.streak,
      nextDay: checkin.nextDay,
      canClaim: checkin.canClaim,
      schedule: checkin.schedule,
      empty: checkinEmptyReason({ streak: checkin.streak }),
    },
  };
}
