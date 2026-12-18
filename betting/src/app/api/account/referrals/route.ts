import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { tenantById } from '@/lib/tenant';
import {
  referralMinClaimCents, referralMilestoneWageringMultiplier, referralMilestoneExpiryDays,
  referralProgramState, referralRuleState, referralRateConfig,
} from '@/lib/referralConfig';
import { boostedPerWan, perWanPctLabel } from '@/lib/referralDailySpec';
import { loadCategoryMaps } from '@/lib/gameCategories';
import { listVenues } from '@/lib/venues';
import { activeBoostBps } from '@/lib/promoBoost';
import { getReferralPending, getReferralOwed, getReferralMilestoneStatus, referralClaimOf } from '@/lib/referrals';
import { fromMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { jsonOk, handleError } from '@/lib/api';
import { referralLifetimeFor } from '@/lib/referrals';
import { ensureReferralCode } from '@/lib/referralCode';
import { isValidReferralCode } from '@/lib/referralCodeSpec';
import { referralDailyEarningsPage, referralEarningsSummary, referralInviteesPage } from '@/lib/referralPlayerLists';

export async function GET() {
  try {
    const user = await requireUser();
    const tenant = await tenantById(user.tenantId);

    // 两张明细表只出**第一页**,后面由「加载更多」按页取(`/api/account/referrals/list`,
    // 同一份读侧 `referralPlayerLists`)—— 2026-09-11 返佣盘点 #6:此前各 `take: 50`,
    // 第 51 条之后的记录在任何地方都看不到。
    // **「累计」不许由取回来的那几行加出来**(2026-08-07):累计走数据库求和,邀请人数走真计数 ——
    // 原来这两个数都是 `take: 50` 之后再求和/数长度,推广人邀到第 51 个,页面上的邀请数就永远停在 50。
    const [invitees, invitedTotal, earnings, pending, owed, summary, lifetime] = await Promise.all([
      referralInviteesPage(tenant, user.tenantId, user.id, null),
      prisma.user.count({ where: { tenantId: user.tenantId, referredById: user.id } }),
      referralDailyEarningsPage(user.tenantId, user.id, null),
      getReferralPending(user.tenantId, user.id),
      getReferralOwed(user.tenantId, user.id),
      referralEarningsSummary(tenant, user.id),
      referralLifetimeFor(user.tenantId, user.id),
    ]);
    const milestoneStatus = tenant ? await getReferralMilestoneStatus(tenant, user.id) : { effectiveInvites: 0, milestones: [] };


    // 活动加成(批 4b)。**页面显示的比例必须与结算用的是同一个数** ——
    // 各算一遍的形态是「页面写返 $50、到账按 $62.5 记」,反过来更糟(那是直接的分佣纠纷)。
    // 算法单源 `referralDailySpec.boostedPerWan`(结算排布调的也是它)。
    const boostBps = tenant ? await activeBoostBps(user.tenantId, user.id, 'referral') : 0;
    const rates = referralRateConfig(tenant);
    const [maps, venues] = tenant && rates.levels > 0
      ? await Promise.all([loadCategoryMaps(user.tenantId), listVenues(user.tenantId)])
      : [null, []] as const;
    const labelsOf = (row: readonly number[]) => row.map((v) => perWanPctLabel(boostedPerWan(v, boostBps)));
    // 同序给出万分比整数(已含加成):玩家页的算例按它算(`referralRateDisplaySpec`,与结算同一个 commissionOf)——
    // 展示串是给人看的字符串,不拿来算钱。
    const perWanOf = (row: readonly number[]) => row.map((v) => boostedPerWan(v, boostBps));
    // 大类比例表:按分类自己的排序;全 0 的大类不列(玩家看一排 $0.00 没有意义)。
    const ratesByCategory = (maps?.categories ?? [])
      .filter((c): c is typeof c & { key: string } => !!c.key && (rates.byCategory[c.key] ?? []).some((v) => v > 0))
      .map((c) => ({ key: c.key, label: c.label, levels: labelsOf(rates.byCategory[c.key]), perWan: perWanOf(rates.byCategory[c.key]) }));
    const venueRates = venues
      .filter((v) => v.enabled && rates.byVenue[v.key])
      .map((v) => ({ key: v.key, label: v.name, levels: labelsOf(rates.byVenue[v.key]), perWan: perWanOf(rates.byVenue[v.key]) }));
    const minClaim = referralMinClaimCents(tenant);
    // 「可领」与「我的」待办同一个口径(优惠中心 PRD §3.6)—— 各算一遍的形态是
    // 「待办说可领、点进去按钮灰着」。
    const claim = referralClaimOf(pending, minClaim);

    return jsonOk({
      // 推广计划此刻在哪一档(返佣盘点 #2)。页面据此说真话:没配过 / 已暂停 / 在跑。
      programState: referralProgramState(tenant),
      // 旧格式(25 位小写)的推广码就地换成新格式(PO 2026-09-11「存量全部换成 10 位」)。
      // 与回填脚本同一个函数 —— 回填没跑也会随推广人打开这一页逐个自愈。
      referralCode: isValidReferralCode(user.referralCode) ? user.referralCode : await ensureReferralCode(user.id),
      // 新规则生效了没有(PRD 2026-09-17 §3.8):没生效时页面说「规则调整中」,不列比例。
      ruleState: referralRuleState(tenant),
      levelCount: rates.levels,
      boostActive: boostBps > 0,
      ratesByCategory,
      venueRates,
      minClaim: fromMinorUnits(minClaim, ACCOUNT_CURRENCY),
      pending: pending.map((p) => ({ currency: p.currency, amount: fromMinorUnits(p.balance, p.currency) })),
      claimable: claim.claimable,
      pendingUsd: fromMinorUnits(claim.pendingUsdCents, ACCOUNT_CURRENCY),
      // 欠款如实返回(2026-08-08)。此前负余额被 `getReferralPending` 过滤掉,
      // 玩家看到 $0 且零解释 —— 而真实情况是「有注单被撤销、佣金已领走,
      // 新产生的佣金会先抵扣」。数字对不上又没人解释,最后一定变成客服工单。
      owed: owed.map((o) => ({ currency: o.currency, amount: fromMinorUnits(o.owed, o.currency) })),
      owedUsd: fromMinorUnits(owed.find((o) => o.currency === ACCOUNT_CURRENCY)?.owed ?? 0n, ACCOUNT_CURRENCY),
      // 玩家页要按**真实配置**说明里程碑是不是要打码 —— 写死一句「无需打码」正是
      // 2026-08-07 查出的那个错文案(默认 1 倍,发的是锁定奖金)。
      milestoneWagering: referralMilestoneWageringMultiplier(tenant),
      // 有效期同理(盘点 #4):页面写死「30 天」而运营可改成 1~365 天,玩家会被告知错误的期限。
      milestoneExpiryDays: referralMilestoneExpiryDays(tenant),
      effectiveInvites: milestoneStatus.effectiveInvites,
      milestones: milestoneStatus.milestones,
      total: invitedTotal,
      referrals: invitees.items,
      referralsNext: invitees.nextCursor,
      earningsTotals: Array.from(lifetime.entries()).map(([currency, amount]) => ({
        currency,
        total: fromMinorUnits(amount, currency),
      })),
      monthUsd: summary.monthUsd,
      yesterdayUsd: summary.yesterdayUsd,
      earnings: earnings.items,
      earningsNext: earnings.nextCursor,
    });
  } catch (e) {
    return handleError(e);
  }
}
