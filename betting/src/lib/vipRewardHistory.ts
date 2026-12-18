import 'server-only';
import type { VipRewardType } from '@prisma/client';
import { prisma } from './prisma';
import { VIP_REWARD_HISTORY_MAX } from './playerRewardsSpec';

// VIP 礼金的**发放流水**(2026-09-05,T14 / 审计 #7 后半)。
//
// 客服每天被问的是「我上周三那笔月礼金到底发了没」,而 T08 只给到了**规则**
//(这一档周礼金多少、几号结算、活跃门槛多少)。规则答不了「实际发了没」。
//
// **这份实现只有一份,玩家 VIP 中心与后台 360 抽屉同调**(`/api/vip/rewards`
// 与 `adminPlayerRewards.ts`)。此前它内联在玩家路由体里,后台要用只能照抄一遍 ——
// 而后台照谓词再拼一遍的形态是「后台写着发了、玩家页空着」,两边代码单看都对
//(2026-08-16 实撞;规范:admin-design.md「后台显示『玩家看不看得到』时,数必须与玩家端同源」)。
//
// ⚠️ 这里是**只读**:不发钱、不补发、不改打码。发放与补发在 `vipRewards.ts`。

/** 一行流水的展示状态。`DIRECT` = 免打码礼金,直入余额(没有关联锁定奖金)。 */
export type VipRewardStatus = 'DIRECT' | 'ACTIVE' | 'COMPLETED' | 'EXPIRED' | 'CANCELLED';

export interface VipRewardHistoryRow {
  type: VipRewardType;
  tierLevel: number;
  amountCents: bigint;
  periodKey: string;
  createdAt: Date;
  status: VipRewardStatus;
  /** 打码进度 / 要求(免打码礼金为 null)。 */
  progressCents: bigint | null;
  requiredCents: bigint | null;
  /** 已转成可提现的金额(COMPLETED 时非 0)。 */
  convertedCents: bigint | null;
}

/**
 * 某个玩家的礼金发放流水(倒序,最多 `VIP_REWARD_HISTORY_MAX` 条)。
 *
 * `scope` 必须**同时**带租户与用户(资金类查询的双重作用域,见 multi-tenant-isolation.md)——
 * 关联奖金那一查也走同一个 scope,不是只按 id 捞。
 */
export async function vipRewardHistory(scope: { tenantId: string; userId: string }): Promise<VipRewardHistoryRow[]> {
  const rewards = await prisma.vipReward.findMany({ where: scope, orderBy: { createdAt: 'desc' }, take: VIP_REWARD_HISTORY_MAX });

  // 需打码的礼金关联锁定奖金(BonusGrant),状态是打码/转真金的**唯一事实源** ——
  // 展示必须读它的实时 status/进度,而非「当初是否需打码」的静态标志(否则打码完成、
  // 钱已转可提现,记录仍恒显示打码中)。tenant+user 双作用域。
  const grantIds = rewards.map((r) => r.grantId).filter((id): id is string => !!id);
  const grants = grantIds.length
    ? await prisma.bonusGrant.findMany({
      where: { ...scope, id: { in: grantIds } },
      select: { id: true, status: true, wageringProgressCents: true, wageringRequiredCents: true, convertedCents: true },
    })
    : [];
  const grantById = new Map(grants.map((g) => [g.id, g]));

  return rewards.map((r) => {
    const g = r.grantId ? grantById.get(r.grantId) : null;
    // 免打码礼金无 grant(直入余额);需打码礼金按关联 grant 的实时状态展示。
    // grant 丢失(理论不应发生)回退 ACTIVE,避免把未完成误报为已到账。
    const status: VipRewardStatus = !r.grantId
      ? 'DIRECT'
      : (g?.status as Exclude<VipRewardStatus, 'DIRECT'> | undefined) ?? 'ACTIVE';
    return {
      type: r.type,
      tierLevel: r.tierLevel,
      amountCents: r.amountCents,
      periodKey: r.periodKey,
      createdAt: r.createdAt,
      status,
      progressCents: g ? g.wageringProgressCents : null, // 打码中进度
      requiredCents: g ? g.wageringRequiredCents : null,
      convertedCents: g ? g.convertedCents : null, // 已转可提现金额(COMPLETED)
    };
  });
}
