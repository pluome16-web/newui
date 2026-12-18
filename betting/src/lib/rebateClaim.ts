import 'server-only';
import { Prisma, type Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { fromMinorUnits, ACCOUNT_CURRENCY } from './money';
import { rebateClaimMinCents } from './vipConfig';
import { postClaimPayout } from './rewards';
import { DomainError } from './domainError';
import { rebateDayKeys } from './rebatePlayerView';
import { tenantTzOffsetMin } from './tenant';

// 返水领取(领取制,PRD 2026-07-13)。计提只累加 RebateSettlement(见 rebateAccrual.ts),
// 本模块负责:三数字汇总(累计/可领取/已领取)+ 领取事务(唯一触账本的地方)。
// 领取模式复刻 referral claim(资损审计过):advisory lock 串行 + 锁行复检 + 一条分录。

const CUR = ACCOUNT_CURRENCY;

/**
 * 返水领取的**业务拒绝**(没攒够 / 没得领)。领取模式复刻 referral claim,而它那边
 * 早就有 `ReferralClaimError extends DomainError`,返水这一半漏了 —— 于是同一个动作
 * 在两个页面上的失败长得完全不同:返佣说「未达最低领取门槛($10)」,
 * 返水说「服务器错误,请稍后重试」并在服务端记一条 500(见 `domainError.ts` 头注释)。
 */
export class RebateClaimError extends DomainError {}

/**
 * 昨日返水(2026-09-11 返水页改版,PO 定口径 A):**昨天打的流水**产生的返水 ——
 * 结算行按 dateKey = 昨天(站点时区)求和,含今天凌晨才结出来的日结部分(冲正后的净额)。
 * 日结任务每小时跑、零点后约 1 小时内结完,所以凌晨那一小时里它可能还不含日结部分。
 * 日期键与返水页卡片上的「昨日返」**同一个函数**(`rebateDayKeys`)。
 */
export async function rebateYesterdayCents(tenant: Tenant, userId: string, now = new Date()): Promise<bigint> {
  const { yesterday } = rebateDayKeys(now, tenantTzOffsetMin(tenant));
  const agg = await prisma.rebateSettlement.aggregate({
    _sum: { rebateCents: true },
    where: { tenantId: tenant.id, userId, dateKey: yesterday },
  });
  return agg._sum.rebateCents ?? 0n;
}

export interface RebateOverview {
  totalCents: bigint; // 累计计提
  claimedCents: bigint; // 已领取
  claimableCents: bigint; // 可领取 = total - claimed
  minClaimCents: bigint; // 领取门槛(租户可配,默认 $10)
}

export async function rebateOverview(tenant: Tenant, userId: string): Promise<RebateOverview> {
  const agg = await prisma.rebateSettlement.aggregate({
    _sum: { rebateCents: true, claimedCents: true },
    where: { tenantId: tenant.id, userId },
  });
  const total = agg._sum.rebateCents ?? 0n;
  const claimed = agg._sum.claimedCents ?? 0n;
  // **夹到 0**(2026-09-04,PRD D-2):被撤销的注会把它那笔计提从 rebateCents 里减掉,
  // 而钱可能**已经领走了** —— 那一行于是欠着(claimed > rebate)。产品裁定是「记欠、
  // 由后续计提抵扣」,所以差额允许为负,但玩家看到的可领取不许是负数。
  const claimable = total - claimed;
  return { totalCents: total, claimedCents: claimed, claimableCents: claimable > 0n ? claimable : 0n, minClaimCents: rebateClaimMinCents(tenant) };
}

// 领取全部可领取返水 → 一条 EXTERNAL→USER 分录。并发/资损防线:
// - per-(tenant,user) advisory xact lock 串行化并发领取(双击/多标签);
// - 锁内 SELECT ... FOR UPDATE 读未领满的行:选中行的 rebateCents 在本事务内**冻结**
//   (实时计提对已锁行的 increment 排队到本事务提交后),故 `claimedCents = rebateCents`
//   等价于 `claimed += 锁内差额`,且只更新选中 id(不 re-scan,避免圈进 SELECT 之后
//   新插入、未计入本次 amount 的行 → 防把没入账的钱标成已领,PRD R4)。
export async function claimRebate(tenant: Tenant, userId: string): Promise<{ amountCents: bigint }> {
  const min = rebateClaimMinCents(tenant);
  const lockKey = `rebate-claim:${tenant.id}:${userId}`;

  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
    // `<>` 而不是 `<`(2026-09-04,PRD D-2):**欠着的行也要圈进来**。冲正会把一笔已经
    // 领走的返水从 rebateCents 里减掉,那一行变成 claimed > rebate = 欠款;只圈
    // `claimed < rebate` 的话,玩家页显示可领取 0(总额已夹),而领取接口照发新计提的钱 ——
    // 「记欠、由后续计提抵扣」就只剩了显示的一半。已领满的行(两数相等)仍然排除,
    // 否则每次领取都要锁住这个玩家历史上的每一行。
    const rows = await tx.$queryRaw<{ id: string; rebateCents: bigint; claimedCents: bigint }[]>`
      SELECT "id", "rebateCents", "claimedCents" FROM "RebateSettlement"
      WHERE "tenantId" = ${tenant.id} AND "userId" = ${userId} AND "claimedCents" <> "rebateCents"
      FOR UPDATE`;
    // amount = 净可领取(欠款行贡献负数)。下面把选中行一律置 claimed = rebate,
    // 于是这一笔付出去之后净差额归零 —— 欠款是被这次领取抵掉的,不是被抹掉的。
    let amount = 0n;
    const ids: string[] = [];
    for (const r of rows) { amount += r.rebateCents - r.claimedCents; ids.push(r.id); }
    if (amount <= 0n) throw new RebateClaimError('当前无可领取返水');
    if (amount < min) throw new RebateClaimError(`可领取返水不足,满 $${fromMinorUnits(min, CUR)} 可领取`);

    {
      // **只换 posting 这一步**。返水是不触账本的计数器模型(RebateSettlement),
      // 上面的 advisory lock + 多行 FOR UPDATE + 下面的 claimedCents 回写才是幂等来源,
      // 它们全部留在本域 —— 套 accrueClaimable 等于给返水引入一套全新的记账。
      // 领取类不落 RewardGrant(ADR-21 第 3 条):同一用户下次攒够了还要再领。
      await postClaimPayout(tx, {
        tenantId: tenant.id, userId, amountCents: amount, reason: 'rebate_claim',
        // 写明上游幂等锚,使"谁绕过了 RewardGrant"可 grep 枚举。
        claimAnchor: 'RebateSettlement.claimedCents + advisory lock',
        // amount/rows 今天没有消费方,但它们在玩家余额记录里可见 —— 改调不该顺手删。
        journalMeta: { amount: amount.toString(), rows: ids.length },
      });
    }
    // `ids` 只来自上面那条按本租户 + 本玩家取回的行;这里仍带租户条件 —— 按一组 id 批量改的语句
    // 不算按行收敛(裸 SQL 租户扫描器 2026-09-18 起的口径),不带就得去登记表签字。
    await tx.$executeRaw(Prisma.sql`UPDATE "RebateSettlement" SET "claimedCents" = "rebateCents" WHERE "tenantId" = ${tenant.id} AND "id" IN (${Prisma.join(ids)})`);
    return { amountCents: amount };
  });
}
