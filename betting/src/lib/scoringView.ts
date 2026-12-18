import 'server-only';
import type { Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { tenantTzOffsetMin } from './tenant';
import { scoringConfigOf, type ScoringConfig } from './scoringConfig';
import { dayKeyOf, asOfUtc, addDays } from './scoringPeriods';
import {
  influenceOf, scoreOf, tierOfScore, TIER_LABEL, TIER_SERVICE, SCORE_KEYS,
  type Tier, type Components, type ScoreKey,
} from './scoringSpec';

// 客户评级配置页的**读侧**(PRD docs/prd/2026-09-14-advanced-scoring.md §3.6)。
// 页面要一眼看出「每档多少人、这档该做什么、比上月多了还是少了」,所以这里一次把
// 分布、环比、参考分布状态、每项影响力、L4 待审数都算好。

const TIERS: Tier[] = ['OBSERVING', 'L1', 'L2', 'L3', 'L4'];

/** 算影响力取多少人的样本。标准差不需要全量,一千人足够稳。 */
const INFLUENCE_SAMPLE = 1000;

export interface TierRow {
  tier: Tier;
  label: string;
  service: string;
  count: number;
  /** 占比(万分比,避免浮点)。 */
  shareBps: number;
  /** 与上月同期的人数差;**没有历史快照时为 null**,界面显示「—」而不是 0。 */
  delta: number | null;
}

export interface ScoringOverview {
  tiers: TierRow[];
  total: number;
  /** 每项实际拉开多少差距(0..100)。「活动参与」当前恒为 0,那是设计内的信号。 */
  influence: Record<ScoreKey, number>;
  refDist: { version: number; sampleSize: number; builtAt: Date } | null;
  /** true = 参考分布不可用,整租户影子运行,页面要显著提示。 */
  shadow: boolean;
  l4Pending: number;
  computedAt: Date | null;
  /** true = 租户存的配置解析失败、正回退默认在跑。 */
  configInvalid: boolean;
}

export async function scoringOverview(tenant: Tenant): Promise<ScoringOverview> {
  const tz = tenantTzOffsetMin(tenant);
  const { config, invalid } = scoringConfigOf(tenant);
  const todayKey = dayKeyOf(new Date(), tz);
  // 环比基准:30 天前那一天的快照。**不是「上个月 1 号」** —— 各月天数不同,
  // 拿自然月做基准会让 2 月的环比天然偏小,而那不是业务变化。
  const prevDate = asOfUtc(addDays(todayKey, -30), tz);

  const [now, prev, refRow, sample, l4Pending, fresh] = await Promise.all([
    prisma.userScore.groupBy({
      by: ['effectiveTier'], where: { tenantId: tenant.id }, _count: true,
    }),
    prisma.userScoreHistory.groupBy({
      by: ['effectiveTier'], where: { tenantId: tenant.id, asOfDate: prevDate }, _count: true,
    }),
    prisma.scoreReferenceDist.findFirst({
      where: { tenantId: tenant.id }, orderBy: { version: 'desc' },
      select: { version: true, sampleSize: true, createdAt: true },
    }),
    prisma.userScore.findMany({
      where: { tenantId: tenant.id, totalScore: { not: null } },
      select: { components: true },
      take: INFLUENCE_SAMPLE,
      orderBy: { updatedAt: 'desc' },
    }),
    prisma.userScore.count({
      where: { tenantId: tenant.id, candidateTier: 'L4', l4Approved: false },
    }),
    prisma.userScore.aggregate({
      where: { tenantId: tenant.id }, _max: { computedAt: true },
    }),
  ]);

  const nowBy = new Map(now.map((r) => [r.effectiveTier as Tier, r._count]));
  const prevBy = new Map(prev.map((r) => [r.effectiveTier as Tier, r._count]));
  const hasHistory = prev.length > 0;
  const total = now.reduce((s, r) => s + r._count, 0);

  const tiers: TierRow[] = TIERS.map((tier) => {
    const count = nowBy.get(tier) ?? 0;
    return {
      tier,
      label: TIER_LABEL[tier],
      service: TIER_SERVICE[tier],
      count,
      shareBps: total > 0 ? Math.round((count / total) * 10000) : 0,
      // 没有那天的快照就给 null —— 显示 0 会被读成「这个月没变化」,那是一句谎话。
      delta: hasHistory ? count - (prevBy.get(tier) ?? 0) : null,
    };
  });

  const rows = sample.map((s) => s.components as unknown as Components);

  return {
    tiers,
    total,
    influence: influenceOf(rows, config.weights),
    refDist: refRow
      ? { version: refRow.version, sampleSize: refRow.sampleSize, builtAt: refRow.createdAt }
      : null,
    shadow: refRow === null,
    l4Pending,
    computedAt: fresh._max.computedAt,
    configInvalid: invalid,
  };
}

export interface PreviewResult {
  tiers: Array<{ tier: Tier; label: string; count: number; delta: number }>;
  total: number;
}

/**
 * 保存前预演:用**新配置**把现有人群重新分档,看分布怎么变。
 *
 * **不重新取数** —— 七项分项分已经存在 `UserScore.components` 里,权重与档位线
 * 只影响「怎么加权、切在哪」。所以预演是纯算,几百毫秒就出结果,
 * 而重新取数要扫账本、要几分钟(运营会以为页面卡死)。
 *
 * 「待观察」的人数**在预演里恒定** —— 那一档由关系时长与参考分布样本量决定,
 * 与权重、档位线都无关。把它算进变化里会让运营以为改权重能把新人变成老人。
 *
 * 分批游标扫,内存里只留计数 —— 十万日活下不许把全表 components 拉进内存。
 */
export async function previewDistribution(
  tenant: Tenant,
  cfg: ScoringConfig,
): Promise<PreviewResult> {
  const nowCount = new Map<Tier, number>();
  const nextCount = new Map<Tier, number>();
  const bump = (m: Map<Tier, number>, t: Tier) => m.set(t, (m.get(t) ?? 0) + 1);

  let cursor: string | undefined;
  for (;;) {
    const batch = await prisma.userScore.findMany({
      where: { tenantId: tenant.id },
      select: { id: true, components: true, effectiveTier: true, candidateTier: true },
      orderBy: { id: 'asc' },
      take: 500,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (batch.length === 0) break;

    for (const row of batch) {
      const cur = row.candidateTier as Tier;
      bump(nowCount, cur);
      if (cur === 'OBSERVING') { bump(nextCount, 'OBSERVING'); continue; }
      const c = row.components as unknown as Components;
      const r = scoreOf(c, cfg.weights);
      bump(nextCount, r.total === null ? 'OBSERVING' : tierOfScore(r.total, cfg.cuts));
    }

    if (batch.length < 500) break;
    cursor = batch[batch.length - 1].id;
  }

  const total = [...nowCount.values()].reduce((s, v) => s + v, 0);
  return {
    total,
    tiers: TIERS.map((tier) => ({
      tier,
      label: TIER_LABEL[tier],
      count: nextCount.get(tier) ?? 0,
      delta: (nextCount.get(tier) ?? 0) - (nowCount.get(tier) ?? 0),
    })),
  };
}

export interface L4Candidate {
  userId: string;
  username: string;
  /** x100 整数。 */
  totalScore: number | null;
  pattern: string;
  relationshipDays: number | null;
}

/** L4 待审队列。审过才允许生效档落 L4(没审过停在 L3)。 */
export async function l4Queue(tenantId: string, take = 20): Promise<L4Candidate[]> {
  const rows = await prisma.userScore.findMany({
    where: { tenantId, candidateTier: 'L4', l4Approved: false },
    select: { userId: true, totalScore: true, components: true },
    orderBy: { totalScore: 'desc' },
    take,
  });
  if (rows.length === 0) return [];

  const users = await prisma.user.findMany({
    where: { tenantId, id: { in: rows.map((r) => r.userId) } },
    select: { id: true, username: true },
  });
  const nameBy = new Map(users.map((u) => [u.id, u.username]));

  return rows.map((r) => {
    const c = r.components as unknown as Components;
    return {
      userId: r.userId,
      username: nameBy.get(r.userId) ?? r.userId,
      totalScore: r.totalScore,
      // 给运营一句「凭什么是他」的依据,而不是只有一个分数。
      pattern: typeof c?.r === 'number' ? tierHintOf(c.r) : '—',
      relationshipDays: typeof c?.t === 'number' ? Math.round((c.t * 90) / 10000) : null,
    };
  });
}

/** 把留存分翻回人话。运营看「连续 3 周活跃」比看「10000 分」有用。 */
function tierHintOf(r: number): string {
  if (r >= 10000) return '连续 3 周活跃';
  if (r >= 6700) return '连续 2 周活跃';
  if (r >= 5000) return '近三周来过 2 周';
  if (r >= 3300) return '近三周只来过 1 周';
  return '近三周未活跃';
}

export { SCORE_KEYS };
