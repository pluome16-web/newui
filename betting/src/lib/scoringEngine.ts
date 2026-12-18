import 'server-only';
import type { Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { failureNoter, failureSummary, type SweepFailures } from './sweepFailures';
import { tenantTzOffsetMin } from './tenant';
import { scoringConfigOf } from './scoringConfig';
import { dayKeyOf, asOfUtc, reviewPeriodOf } from './scoringPeriods';
import { loadReferenceDists } from './scoringReferenceDist';
import { eachUserBatch, loadRawMetrics, SCORING_BATCH } from './scoringMetrics';
import {
  componentsOf, classify, reviewTier, effectiveWithL4Gate,
  type Tier, type Components,
} from './scoringSpec';

// 客户评级的**批算与月度评审**(PRD docs/prd/2026-09-14-advanced-scoring.md)。
//
// 两条路径的幂等方向**相反**,别混:
//   · 每日批算 —— 第二次跑**合法**(改了口径要能重算)→ upsert 覆盖,不给稳定键;
//   · 月度评审 —— 第二次跑**错误**(streak 会加两次,「降级要连续两次」当场失效,
//     一次评审就把人降了)→ 幂等锚是日历周期键 `lastReviewedPeriod`。

/** 一次写库的并发度。500 人一批 × 每人 2 次 upsert,全并发会打满连接池。 */
const WRITE_CONCURRENCY = 25;

async function inChunks<T>(items: T[], size: number, fn: (x: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < items.length; i += size) {
    await Promise.all(items.slice(i, i + size).map(fn));
  }
}

export interface RefreshResult {
  asOfKey: string;
  /** 算出分数的人数。 */
  scored: number;
  /** 落「待观察」的人数(样本不足 / 不满 30 天 / 关键数据缺失)。 */
  observing: number;
  /** 参考分布样本量;`shadow` 为 true 表示分布不可用,整租户影子运行。 */
  sampleSize: number;
  shadow: boolean;
  /** 租户配置解析失败、已回退默认 —— 调用方要计入服务状况,不许静默。 */
  configInvalid: boolean;
  /** true = 今天已经算过,本轮整体跳过。 */
  skipped: boolean;
}

/**
 * 每日批算:算出**候选等级**并落库。
 *
 * 生效等级不在这里动 —— 那是月度评审的事(客服看生效等级,不能天天跳)。
 *
 * 调度是**小时 tick**(照 `vip-monthly`),靠「今天算过没」这道闸收敛成每天一次。
 * 不用 `intervalMs: DAY` 的理由:本仓库的 Job 按 `updatedAt` 抢占,
 * 重启与补跑都会让「一天一次」失准,而少跑一天没有任何信号。
 *
 * `force` 给后台那颗「立即重算」用 —— 运营改完权重要能当场看到结果。
 */
export async function refreshScores(
  tenant: Tenant,
  now: Date = new Date(),
  opts: { force?: boolean } = {},
): Promise<RefreshResult> {
  const tz = tenantTzOffsetMin(tenant);
  const asOfKey = dayKeyOf(now, tz);
  const asOfDate = asOfUtc(asOfKey, tz);
  const { config, invalid } = scoringConfigOf(tenant);

  if (!opts.force) {
    const done = await prisma.userScoreHistory.findFirst({
      where: { tenantId: tenant.id, asOfDate },
      select: { id: true },
    });
    if (done) {
      return {
        asOfKey, scored: 0, observing: 0, sampleSize: 0,
        shadow: false, configInvalid: invalid, skipped: true,
      };
    }
  }

  const dists = await loadReferenceDists(tenant.id);

  let scored = 0;
  let observing = 0;

  await eachUserBatch(tenant.id, async (userIds) => {
    const raw = await loadRawMetrics({ tenantId: tenant.id, asOfKey, tzOffsetMin: tz, userIds });
    const rows = [...raw.values()];

    await inChunks(rows, WRITE_CONCURRENCY, async (m) => {
      const components: Components = componentsOf(m, dists.cutpoints);
      const c = classify({
        components,
        weights: config.weights,
        cuts: config.cuts,
        relationshipDays: m.relationshipDays,
        referenceSample: dists.sampleSize,
      });

      if (c.tier === 'OBSERVING') observing++; else scored++;

      // JSON 无 BigInt,但 components 已经是小整数(x100 的分),可以直接落。
      const payload = {
        totalScore: c.total,
        components: components as unknown as object,
        candidateTier: c.tier,
        dataSufficiency: c.sufficiency,
        missingFields: c.missing,
        refDistVersion: dists.version,
        computedAt: now,
      };

      // ① 当前值:重跑覆盖(每日批算第二次跑是合法的)。
      //    **只写候选档,不碰 downgradeStreak / lastReviewedPeriod** ——
      //    那两样归月度评审;在这里顺手写一下的话,每天都会把评审结果冲掉。
      //
      // ⚠️ **例外:从没评审过的人,生效档直接跟上候选档**(2026-09-14 实机发现)。
      // 「降级要连续两次」保护的是**已经有过等级的人**不要来回跳;而首次落档时
      // 他根本没有「已有等级」—— 不给初值的话,新上线的租户跑完批算,
      // 人群结构整页显示「待观察 100%」,而 L4 待审队列里明明躺着人。
      // 运营看到的是「点了重算没反应」,而每一层单看都是对的。
      // 判据:`lastReviewedPeriod === null` = 这个人从没被评审过 = 首次落档,不是降级。
      const prev = await prisma.userScore.findUnique({
        where: { tenantId_userId: { tenantId: tenant.id, userId: m.userId } },
        select: { lastReviewedPeriod: true, l4Approved: true },
      });
      const firstTime = !prev || prev.lastReviewedPeriod === null;
      // L4 仍然要过人工审核那道闸 —— 首次落档也不许绕过它。
      const seedEffective = firstTime
        ? effectiveWithL4Gate(c.tier, prev?.l4Approved ?? false)
        : undefined;

      await prisma.userScore.upsert({
        where: { tenantId_userId: { tenantId: tenant.id, userId: m.userId } },
        create: { tenantId: tenant.id, userId: m.userId, ...payload, effectiveTier: seedEffective ?? c.tier },
        update: seedEffective ? { ...payload, effectiveTier: seedEffective } : payload,
      });

      // ② 当日快照:同一天重跑覆盖同一行(可复算要求留痕)。
      const snap = {
        totalScore: c.total,
        components: components as unknown as object,
        candidateTier: c.tier,
        dataSufficiency: c.sufficiency,
        scoreVersion: 1,
        refDistVersion: dists.version,
      };
      const existing = await prisma.userScore.findUnique({
        where: { tenantId_userId: { tenantId: tenant.id, userId: m.userId } },
        select: { effectiveTier: true },
      });
      await prisma.userScoreHistory.upsert({
        where: {
          tenantId_userId_asOfDate: { tenantId: tenant.id, userId: m.userId, asOfDate },
        },
        create: {
          tenantId: tenant.id, userId: m.userId, asOfDate,
          effectiveTier: existing?.effectiveTier ?? 'OBSERVING', ...snap,
        },
        update: { effectiveTier: existing?.effectiveTier ?? 'OBSERVING', ...snap },
      });
    });
  });

  return {
    asOfKey, scored, observing,
    sampleSize: dists.sampleSize,
    shadow: dists.version === null,
    configInvalid: invalid,
    skipped: false,
  };
}

export interface ReviewResult {
  period: string;
  /** 本期实际处理了多少人(已评审过的会被跳过)。 */
  reviewed: number;
  upgraded: number;
  downgraded: number;
  /** 第一次够不着、这轮先不降的人数。 */
  pendingDowngrade: number;
  /** true = 本期此前已经跑过,这次整体短路。 */
  alreadyDone: boolean;
}

/**
 * 月度评审:候选等级 → 生效等级。
 *
 * **幂等锚是 `lastReviewedPeriod`**。同一个月第二次跑必须短路 ——
 * 不短路的话 `downgradeStreak` 会加两次,「降级要连续两次评审」当场失效,
 * 一次评审就把人降了,而那正是它要防的事。
 *
 * 调度按**小时 tick + 周期键**跑(照 `vip-monthly`),不是 `intervalMs: 30 天` ——
 * 本仓库的 Job 只有 `intervalMs`、按 `updatedAt` 抢占,重启与补跑都会让「一月一次」失准。
 */
export async function reviewScores(tenant: Tenant, now: Date = new Date()): Promise<ReviewResult> {
  const tz = tenantTzOffsetMin(tenant);
  const period = reviewPeriodOf(dayKeyOf(now, tz));

  let reviewed = 0, upgraded = 0, downgraded = 0, pendingDowngrade = 0;

  // 每轮取「本期还没评审过的前 N 个」。处理完它们的 lastReviewedPeriod 就等于 period,
  // 下一轮自然不再匹配 —— 所以这里不需要游标。
  //
  // ⚠️ `NOT: { lastReviewedPeriod: period }` 会漏掉 null 的那些:SQL 里
  // `NULL <> 'x'` 求值为 NULL 而不是 true,那些人会被永久跳过而且一声不响。
  // 必须显式写成 OR。
  const unreviewed = {
    tenantId: tenant.id,
    OR: [{ lastReviewedPeriod: null }, { lastReviewedPeriod: { not: period } }],
  };

  // 防死循环:某一行更新失败时不至于无限重取。批数上限按十万日活估。
  const MAX_ROUNDS = 1000;
  let rounds = 0;

  for (;;) {
    if (++rounds > MAX_ROUNDS) break;
    const rows = await prisma.userScore.findMany({
      where: unreviewed,
      select: {
        id: true, userId: true, candidateTier: true, effectiveTier: true,
        downgradeStreak: true, l4Approved: true,
      },
      take: SCORING_BATCH,
      orderBy: { id: 'asc' },
    });
    if (rows.length === 0) break;

    await inChunks(rows, WRITE_CONCURRENCY, async (r) => {
      const out = reviewTier(
        { effective: r.effectiveTier as Tier, downgradeStreak: r.downgradeStreak },
        r.candidateTier as Tier,
      );
      // L4 要人工审核过才落生效档;没审过的停 L3。
      const effective = effectiveWithL4Gate(out.effective, r.l4Approved);

      if (out.changed) {
        if (out.effective === r.effectiveTier) { /* 被 L4 闸拦下,不计入升降 */ }
        else if (rankUp(r.effectiveTier as Tier, out.effective)) upgraded++;
        else downgraded++;
      } else if (out.downgradeStreak > 0) {
        pendingDowngrade++;
      }
      reviewed++;

      await prisma.userScore.update({
        where: { id: r.id },
        data: {
          effectiveTier: effective,
          downgradeStreak: out.downgradeStreak,
          lastReviewedPeriod: period,
        },
      });
    });
  }

  return { period, reviewed, upgraded, downgraded, pendingDowngrade, alreadyDone: reviewed === 0 };
}

const RANK: Record<Tier, number> = { OBSERVING: -1, L1: 0, L2: 1, L3: 2, L4: 3 };
function rankUp(from: Tier, to: Tier): boolean {
  return RANK[to] > RANK[from];
}

// ── 全平台 sweep(定时任务的入口)───────────────────────────────────────────
//
// **局部失败刻意不冒泡**:一个租户的配置坏了不该连累另外九个。
// 但代价是「这一轮到底干成了没有」只活在返回值里,而调度器只记「run() 有没有抛」——
// 本项目为此有一整套 `CronOutcome.degraded`,判据登记在 `cronDegraded.ts`。
// 这两个 sweep 的返回字段就是喂给那张表的,改字段要同批改判据。

export interface ScoringSweep extends SweepFailures {
  tenants: number;
  /** 真正跑了批算的租户数(今天已算过的不计)。 */
  ran: number;
  scored: number;
  observing: number;
  /** 参考分布样本不足、整租户影子运行的租户数。 */
  shadowTenants: number;
  /** 配置解析失败、已回退默认的租户数 —— 运营改的值没生效,必须有人看见。 */
  configInvalidTenants: number;
}

async function activeTenants(): Promise<Tenant[]> {
  return prisma.tenant.findMany({ where: { status: 'ACTIVE' } });
}

/** 每日批算,全平台。小时 tick,靠「今天算过没」收敛成每天一次。 */
export async function refreshScoresAll(now: Date = new Date()): Promise<ScoringSweep> {
  const tenants = await activeTenants();
  const fail = failureNoter();
  let ran = 0, scored = 0, observing = 0, shadowTenants = 0, configInvalidTenants = 0;
  for (const t of tenants) {
    try {
      const r = await refreshScores(t, now);
      if (r.skipped) continue;
      ran++;
      scored += r.scored;
      observing += r.observing;
      if (r.shadow) shadowTenants++;
      if (r.configInvalid) configInvalidTenants++;
    } catch (e) { fail.note(e); }
  }
  return { tenants: tenants.length, ran, scored, observing, shadowTenants, configInvalidTenants, ...failureSummary(fail) };
}

export interface ReviewSweep extends SweepFailures {
  tenants: number;
  reviewed: number;
  upgraded: number;
  downgraded: number;
  pendingDowngrade: number;
}

/**
 * 月度评审,全平台。同样小时 tick —— 幂等由 `lastReviewedPeriod` 保证,
 * 本期跑过的人整体短路,所以一小时敲一次不会把谁多降一级。
 */
export async function reviewScoresAll(now: Date = new Date()): Promise<ReviewSweep> {
  const tenants = await activeTenants();
  const fail = failureNoter();
  let reviewed = 0, upgraded = 0, downgraded = 0, pendingDowngrade = 0;
  for (const t of tenants) {
    try {
      const r = await reviewScores(t, now);
      reviewed += r.reviewed;
      upgraded += r.upgraded;
      downgraded += r.downgraded;
      pendingDowngrade += r.pendingDowngrade;
    } catch (e) { fail.note(e); }
  }
  return { tenants: tenants.length, reviewed, upgraded, downgraded, pendingDowngrade, ...failureSummary(fail) };
}
