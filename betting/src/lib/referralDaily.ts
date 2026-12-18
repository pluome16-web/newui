import 'server-only';
import type { Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { DomainError } from './domainError';
import { ACCOUNT_CURRENCY } from './money';
import { tenantTzOffsetMin } from './tenant';
import { rebateDateKey, rebatePrevDateKey, rebateDayWindowUtc } from './rebate';
import { aggregateDailyTurnover, offSpansOrThrow } from './rebateAccrual';
import { openSegments, backfillDateKeys } from './switchOffSpec';
import { netTurnoverCents } from './roundReversalSpec';
import { rebateBlockOf, isRebateExcluded } from './rebateVenueSpec';
import { venueOfGame } from './venues';
import { activeBoostsForUsers, consumeBoostInTx } from './promoBoost';
import { accrueClaimable, keys } from './rewards';
import { scopeBudget } from './rewardScopes';
import { withTxRetry } from './txRetry';
import { failureNoter, failureSummary, type FailureNoter, type SweepFailures } from './sweepFailures';
import {
  referralEnabled, referralRateConfig, referralMinDepositCents, referralTurnoverSince,
  referralLifetimeCapCents, referralDailyCapCents,
} from './referralConfig';
import { refreshReferralMilestones } from './referrals';
import {
  planReferralDay, dayTotals, capRoom, cappedTotals, allocateDay,
  type PlannedRow, type RefereeDay,
} from './referralDailySpec';

/**
 * 全民推广按天结算(PRD `docs/prd/2026-09-17-referral-turnover-commission.md` §3.2)。
 *
 * 骨架照搬返水日结(`settleDailyRebateAll`):每小时一次、逐租户、按租户时区结「昨天」并往前补
 * 3 个**有开着时段**的日子(开关整天关着的日子不占名额,PRD `2026-09-17-switch-off-no-backfill`);
 * 每次从注单表重新汇总(与返水同一个内核 `aggregateDailyTurnover`),不靠累加计数器。
 *
 * **幂等**:同一推广人同一天结第二次是错的。三层:① 锁内查「该推广人该日已有行」就整笔跳过;
 * ② 行的唯一约束;③ 入账幂等键 `referralDaily(referrerId, dateKey, currency)`。
 * 行与那一笔入账在同一个事务里,要么都在要么都不在。
 *
 * **币种**:与返水日结同口径,注额已按记账币种 `ACCOUNT_CURRENCY` 落库,汇总不分币种。
 */

const CUR = ACCOUNT_CURRENCY;
export const REFERRAL_BACKFILL_DAYS = 3;
const IN_CHUNK = 5000;

export class ReferralDailyError extends DomainError {}

function chunks<T>(xs: readonly T[], n = IN_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

export interface ReferralDaySummary { referrers: number; creditedCents: bigint; rows: number }

/** 场馆桶附带的信息(汇总内核按 `gk` 分桶)。 */
interface VenueInfo { gk: string; venueName: string; categoryKey: string }

/**
 * 结某个租户某一天。起算时刻落在这一天里时,窗口从起算时刻开始(PO 7A:之前的下注不计佣)。
 * 整天都早于起算时刻 → 不结。
 *
 * **推广开关关着的时段也切掉**(PRD `2026-09-17-switch-off-no-backfill` §3.2):一天里关过几个小时,
 * 只算开着的那几段;整天关着 → 不结。起算时刻与关闭记录交给同一个纯函数 `openSegments`,不各写一遍。
 */
export async function settleReferralDay(
  tenant: Tenant, dateKey: string, since: Date, fail?: FailureNoter,
): Promise<ReferralDaySummary> {
  const out: ReferralDaySummary = { referrers: 0, creditedCents: 0n, rows: 0 };
  const tenantId = tenant.id;
  const tz = tenantTzOffsetMin(tenant);
  const [dayStart, dayEnd] = rebateDayWindowUtc(dateKey, tz);
  const segments = openSegments(dayStart, dayEnd, since, offSpansOrThrow(tenant, 'referral'));
  if (segments.length === 0) return out;

  const rates = referralRateConfig(tenant);
  const minDeposit = referralMinDepositCents(tenant);
  if (rates.levels < 1 || minDeposit === null) {
    // 起算过、配置却缺了(只可能是被直接改库):不猜,整租户记一次失败让服务状况页亮黄灯。
    throw new ReferralDailyError(`推广比例级数或有效下线门槛缺失,${dateKey} 未结算`);
  }

  // ① 汇总:与返水同一个内核。进桶 = 不在返水排除名单(PO 1A 沿用)+ 归得到场馆;不看返水是否定价。
  const block = rebateBlockOf(tenant.config);
  const resolve = async (gameCode: string, kind: 'inhouse' | 'provider'): Promise<VenueInfo | null> => {
    if (isRebateExcluded(block, gameCode)) return null;
    const v = await venueOfGame(tenantId, gameCode, kind);
    return v ? { gk: v.key, venueName: v.name, categoryKey: v.categoryKey } : null;
  };
  const buckets = await aggregateDailyTurnover(tenant, segments, resolve);
  if (buckets.size === 0) return out;

  // ② 推荐链:先取有投注的玩家的上级,再逐级往上补齐(最多级数那么多层)。
  const parents = new Map<string, string | null>();
  const status = new Map<string, string>();
  async function loadUsers(ids: readonly string[]) {
    const need = ids.filter((id) => !parents.has(id));
    for (const part of chunks(need)) {
      const rows = await prisma.user.findMany({
        where: { tenantId, id: { in: part } }, select: { id: true, referredById: true, status: true },
      });
      for (const u of rows) { parents.set(u.id, u.referredById); status.set(u.id, u.status); }
      for (const id of part) if (!parents.has(id)) parents.set(id, null);
    }
  }
  await loadUsers([...buckets.keys()]);
  const refereeIds = [...buckets.keys()].filter((id) => parents.get(id));
  if (refereeIds.length === 0) return out;
  let frontier = refereeIds.map((id) => parents.get(id)!).filter(Boolean);
  for (let l = 1; l <= rates.levels && frontier.length > 0; l++) {
    await loadUsers(frontier);
    frontier = frontier.map((id) => parents.get(id)).filter((v): v is string => !!v && !parents.has(v));
  }

  // ③ 有效下线:到账时间在这一天结束之前的 CREDITED 充值合计 ≥ X(按当天结束取数,重跑结论不变)。
  const deposited = new Map<string, bigint>();
  for (const part of chunks(refereeIds)) {
    const rows = await prisma.depositOrder.groupBy({
      by: ['userId'],
      where: { tenantId, userId: { in: part }, status: 'CREDITED', creditedAt: { lt: dayEnd } },
      _sum: { creditedUsdCents: true },
    });
    for (const r of rows) deposited.set(r.userId, r._sum.creditedUsdCents ?? 0n);
  }

  const referees: RefereeDay[] = refereeIds.map((id) => ({
    refereeId: id,
    effective: (deposited.get(id) ?? 0n) >= minDeposit,
    venues: [...buckets.get(id)!.values()].map((b) => ({
      venueKey: b.info.gk, venueName: b.info.venueName, categoryKey: b.info.categoryKey,
      turnoverCents: netTurnoverCents(b.turnover, b.refunded),
    })),
  }));

  const referrerIds = [...new Set([...parents.values()].filter((v): v is string => !!v))];
  const activeReferrers = new Set(referrerIds.filter((id) => status.get(id) === 'ACTIVE'));
  // 加成快照(按推广人);真正扣额度在各自事务里锁内复检。
  const boosts = await activeBoostsForUsers(prisma, tenantId, [...activeReferrers], 'referral');
  const plan = planReferralDay({
    referees, parents, activeReferrers, rates,
    boostBpsByReferrer: new Map([...boosts].map(([uid, b]) => [uid, b.boostBps])),
  });

  const lifetimeCap = referralLifetimeCapCents(tenant);
  const dailyCap = referralDailyCapCents(tenant);
  const milestoneReferrers = new Set<string>();

  // ④ 逐个推广人一个事务。一个人失败不打断其余,但要被看见(itemErrors → 服务状况页黄灯)。
  for (const [referrerId, rows] of plan) {
    try {
      const r = await withTxRetry(() => settleReferrerDay({
        tenantId, referrerId, dateKey, rows, lifetimeCap, dailyCap, boostId: boosts.get(referrerId)?.id ?? null,
      }));
      if (!r.wrote) continue;
      out.referrers += 1;
      out.rows += rows.length;
      out.creditedCents += r.creditedCents;
      if (rows.some((x) => x.level === 1)) milestoneReferrers.add(referrerId);
    } catch (e) {
      if (fail) fail.noteItem(e); else throw e;
    }
  }

  // ⑤ 一级下线的累计有效投注涨了 → 顺手看一眼里程碑。失败只记数,不回滚佣金。
  for (const referrerId of milestoneReferrers) {
    try { await refreshReferralMilestones(tenant, referrerId); } catch (e) { fail?.noteItem(e); }
  }
  return out;
}

async function settleReferrerDay(a: {
  tenantId: string; referrerId: string; dateKey: string; rows: readonly PlannedRow[];
  lifetimeCap: bigint; dailyCap: bigint; boostId: string | null;
}): Promise<{ wrote: boolean; creditedCents: bigint }> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`refday:${a.tenantId}:${a.referrerId}:${a.dateKey}`}, 0))`;
    const done = await tx.referralDailyEarning.findFirst({
      where: { tenantId: a.tenantId, referrerId: a.referrerId, dateKey: a.dateKey, currency: CUR }, select: { id: true },
    });
    if (done) return { wrote: false, creditedCents: 0n };

    const totals = dayTotals(a.rows);
    let room: bigint | null = null;
    if ((a.lifetimeCap > 0n || a.dailyCap > 0n) && totals.grossTotal > 0n) {
      // 同一推广人可能被别的结算日同时写入(补结 3 天)—— 与旧逐局那把封顶锁同名,两边串行。
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`refcap:${a.tenantId}:${a.referrerId}`}, 0))`;
      const [oldSum, newSum] = await Promise.all([
        tx.referralEarning.aggregate({ where: { tenantId: a.tenantId, referrerId: a.referrerId, currency: CUR }, _sum: { amount: true } }),
        tx.referralDailyEarning.aggregate({ where: { tenantId: a.tenantId, referrerId: a.referrerId, currency: CUR }, _sum: { amountCents: true } }),
      ]);
      room = capRoom({
        lifetimeCap: a.lifetimeCap, dailyCap: a.dailyCap,
        lifetimePaid: (oldSum._sum.amount ?? 0n) + (newSum._sum.amountCents ?? 0n),
        // 这个推广人这一天的行与入账是一次写完的,锁内查到没有行 → 当天已入账为 0。
        dayPaid: 0n,
      });
    }
    const t = cappedTotals(totals, room);
    let taken = 0n;
    if (a.boostId && t.wantExtra > 0n) {
      taken = (await consumeBoostInTx(tx, { tenantId: a.tenantId, boostId: a.boostId, wantExtraCents: t.wantExtra })).extraCents;
    }
    const settled = allocateDay(a.rows, t.baseAllowed, taken);
    const total = t.baseAllowed + taken;
    if (total > 0n) {
      const res = await accrueClaimable(tx, {
        tenantId: a.tenantId, userId: a.referrerId, account: 'REFERRAL',
        amountCents: total, currency: CUR, reason: 'referral_commission',
        idempotencyKey: keys.referralDaily(a.referrerId, a.dateKey, CUR),
        budgetRef: scopeBudget('mech:referral'),
        sourceType: 'referral',
        // 推广人余额记录里那一列:哪一天的佣金。
        reference: `referral-day:${a.dateKey}`,
        journalMeta: { dateKey: a.dateKey },
        sourceMeta: { dateKey: a.dateKey, rows: settled.length, boostExtraCents: taken.toString() },
      });
      // 锁内查过没有行、行与入账同事务 —— 键却已存在,只可能是数据被别处改过。抛出去回滚整笔并记失败。
      if (!res.granted) throw new ReferralDailyError(`推广佣金入账被幂等键挡下(已有同键发放记录):${a.referrerId} ${a.dateKey}`);
    }
    await tx.referralDailyEarning.createMany({
      data: settled.map((r) => ({
        tenantId: a.tenantId, referrerId: r.referrerId, refereeId: r.refereeId, dateKey: a.dateKey,
        venueKey: r.venueKey, venueName: r.venueName, categoryKey: r.categoryKey, level: r.level, currency: CUR,
        turnoverCents: r.turnoverCents, ratePerWanCents: r.ratePerWan,
        baseCents: r.baseCents, amountCents: r.amountCents, zeroReason: r.zeroReason,
      })),
    });
    return { wrote: true, creditedCents: total };
  });
}

/** 一个租户:结「昨天」并往前补 3 个有开着时段的日子(整天关着的不占名额)。 */
export async function settleReferralDaily(tenantId: string, now = new Date(), fail?: FailureNoter): Promise<ReferralDaySummary> {
  const out: ReferralDaySummary = { referrers: 0, creditedCents: 0n, rows: 0 };
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
  if (!tenant || !referralEnabled(tenant)) return out;
  const since = referralTurnoverSince(tenant);
  if (!since) return out;
  const tz = tenantTzOffsetMin(tenant);
  // 跑的这一刻开着不够,要看**那一天**哪几段开着 —— 否则关了又在 3 天内打开,关闭那几天被整天补结(关卡验收 R-1)。
  const dateKeys = backfillDateKeys({
    yesterdayKey: rebatePrevDateKey(rebateDateKey(now, tz)), tzOffsetMin: tz, since,
    spans: offSpansOrThrow(tenant, 'referral'), want: REFERRAL_BACKFILL_DAYS,
  });
  for (const dateKey of dateKeys) {
    const r = await settleReferralDay(tenant, dateKey, since, fail);
    out.referrers += r.referrers; out.creditedCents += r.creditedCents; out.rows += r.rows;
  }
  return out;
}

/** 定时任务入口 `referral-daily`。 */
export async function settleReferralDailyAll(now = new Date()): Promise<{ tenants: number; referrers: number; creditedCents: string } & SweepFailures> {
  const tenants = await prisma.tenant.findMany({ where: { status: 'ACTIVE' }, select: { id: true } });
  const fail = failureNoter();
  let credited = 0n; let referrers = 0;
  for (const t of tenants) {
    try {
      const r = await settleReferralDaily(t.id, now, fail);
      credited += r.creditedCents; referrers += r.referrers;
    } catch (e) { fail.note(e); }
  }
  return { tenants: tenants.length, referrers, creditedCents: credited.toString(), ...failureSummary(fail) };
}
