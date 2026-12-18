import 'server-only';
import type { Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { rebateOverview } from './rebateClaim';
import { getCheckinStatus } from './checkin';
import { listForUser } from './notifications';
import { referralClaimSummary } from './referrals';

// 个人中心左菜单 / 移动列表上的**状态角标**,以及账户总览的「待办」数据源。
//
// 这里只做**聚合读**,一条写入都没有。每一项都必须能对上它所指向的那个页面里的数字 ——
// 角标与目标页不一致,比没有角标更糟:玩家会以为系统在骗他,然后来问客服。
// 所以每项都直接复用该功能自己的读侧函数(rebateOverview / getCheckinStatus),
// 绝不在这里重算口径。
export interface MemberBadges {
  unreadMessages: number;
  /** 返水可领(分);未达最低领取门槛时为 0 —— 显示一个点进去领不了的数字没有意义 */
  rebateClaimableCents: bigint;
  /** 锁定中的奖金合计(分):还在打码、尚未解锁转入可提现余额的部分 */
  lockedBonusCents: bigint;
  /** 推广佣金满门槛可领(与推广页领取按钮同一口径,`referralClaimSummary`)。2026-09-11 起进「我的」待办 ——
   *  此前攒够门槛也没有任何提醒,玩家不进推广页就不知道。 */
  referralClaimable: boolean;
  /** 美元那一格的待结算(分),只给待办写金额用;可领却为 0 时待办不写金额。 */
  referralPendingCents: bigint;
  /** 这个租户开着每日签到吗(T13)。**关闭时整个签到入口要消失**,不只是角标 ——
   *  留一个点进去写着「暂未开放」的菜单项,比没有这一项更糟。 */
  checkinEnabled: boolean;
  checkinAvailable: boolean;
  checkinStreak: number;
  /** 待到账充值笔数(已提交/确认中) */
  pendingDeposits: number;
  /** 审核中/打款中的提现笔数与冻结金额(分) */
  pendingWithdrawals: number;
  pendingWithdrawalCents: bigint;
  /** 该租户强制支付密码、而玩家尚未设置 —— 不设会在提现时被挡下 */
  needsPaymentPassword: boolean;
  /** 该租户开了提现地址白名单、而玩家一个地址都没绑 —— 不绑完全无法提现 */
  needsWithdrawAddress: boolean;
}

export async function memberBadges(tenant: Tenant, userId: string): Promise<MemberBadges> {
  const cfg = (tenant.config ?? {}) as Record<string, unknown>;
  const wd = (cfg.withdrawal ?? {}) as Record<string, unknown>;

  const [inbox, rebate, checkin, deposits, withdrawAgg, bonusAgg, user, addrCount, referral] = await Promise.all([
    // 复用站内信自己的读侧函数 —— 未读判定(audience / NotificationRead)口径只有一处
    listForUser(tenant.id, userId).catch(() => null),
    rebateOverview(tenant, userId).catch(() => null),
    getCheckinStatus(userId, tenant.config ?? null).catch(() => null),
    prisma.depositOrder.count({
      where: { tenantId: tenant.id, userId, status: { in: ['CREATED', 'CONFIRMING'] } },
    }).catch(() => 0),
    prisma.transaction.aggregate({
      _count: true, _sum: { amount: true },
      where: { tenantId: tenant.id, userId, type: 'WITHDRAWAL', status: { in: ['PENDING', 'PROCESSING'] } },
    }).catch(() => null),
    prisma.bonusGrant.aggregate({
      _sum: { amountCents: true },
      where: { tenantId: tenant.id, userId, status: 'ACTIVE' },
    }).catch(() => null),
    prisma.user.findFirst({ where: { id: userId }, select: { paymentPasswordHash: true } }).catch(() => null),
    prisma.withdrawalAddress.count({ where: { tenantId: tenant.id, userId } }).catch(() => 0),
    referralClaimSummary(tenant, userId).catch(() => null),
  ]);

  const claimable = rebate ? (rebate.claimableCents >= rebate.minClaimCents ? rebate.claimableCents : 0n) : 0n;

  return {
    unreadMessages: inbox?.unread ?? 0,
    rebateClaimableCents: claimable,
    lockedBonusCents: bonusAgg?._sum.amountCents ?? 0n,
    referralClaimable: referral?.claimable ?? false,
    referralPendingCents: referral?.pendingUsdCents ?? 0n,
    // 口径单源:`getCheckinStatus` 已经把开关摁进 `canClaim` 了,这里**不再自己判一次**
    // ——角标与目标页各算一次必漂(见本文件头注释)。取不到状态时按"关"算:
    // 宁可少显示一个入口,也不要显示一个点进去领不到钱的入口。
    checkinEnabled: checkin?.enabled ?? false,
    checkinAvailable: checkin?.canClaim ?? false,
    checkinStreak: checkin?.streak ?? 0,
    pendingDeposits: deposits,
    pendingWithdrawals: withdrawAgg?._count ?? 0,
    pendingWithdrawalCents: withdrawAgg?._sum.amount ?? 0n,
    needsPaymentPassword: wd.requirePaymentPassword === true && !user?.paymentPasswordHash,
    needsWithdrawAddress: wd.whitelistOnly === true && addrCount === 0,
  };
}
