import 'server-only';
import type { Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { tenantTzOffsetMin } from './tenant';
import { cutpointsOf, OBSERVING_DAYS, MIN_REFERENCE_SAMPLE } from './scoringSpec';
import { eachUserBatch, loadRawMetrics } from './scoringMetrics';
import { dayKeyOf } from './scoringPeriods';

// 参考分布(PRD docs/prd/2026-09-14-advanced-scoring.md §3.3)。
//
// E / D7 / D30 三项金额按**经验百分位**换算成 0-100 分,而不是按「满分线」。
// 满分线会随业务增长通胀(老用户全饱和),要人定期去校准 —— 旧画像页上自己就印着
// 那句「建议每季度对照分布校准一次」。百分位跟着人群自己长,不用人管。
//
// 代价是**重建分布会让所有人的分数变动**:排名是相对的,别人变了你的名次就变。
// 缓冲在评审那一层:候选等级当天跟着动,生效等级要到月度评审才变,
// 所以客服看到的等级不会跳(PO 2026-09-14 定「几天可以跑一次」时确认过这个取舍)。

/** 参与百分位换算的三项。B / R / T 按公式直接算,不走分布。 */
export const DIST_METRICS = ['e', 'd7', 'd30'] as const;
export type DistMetric = (typeof DIST_METRICS)[number];

export interface ReferenceDists {
  /** 每项 101 个升序切点;**空数组 = 样本不足**,调用方据此进影子运行。 */
  cutpoints: Record<DistMetric, bigint[]>;
  sampleSize: number;
  version: number | null;
}

export const EMPTY_DISTS: ReferenceDists = {
  cutpoints: { e: [], d7: [], d30: [] },
  sampleSize: 0,
  version: null,
};

/** 读该租户当前生效的参考分布(版本号最大的那一批)。 */
export async function loadReferenceDists(tenantId: string): Promise<ReferenceDists> {
  const rows = await prisma.scoreReferenceDist.findMany({
    where: { tenantId },
    orderBy: { version: 'desc' },
    take: DIST_METRICS.length,
  });
  if (rows.length === 0) return EMPTY_DISTS;

  // 三项是同批建的,所以同一个 version。取最大那个版本的行,少一项就当整批不可用 ——
  // 混用两个版本的分布会让三项分数不在同一把尺子上,而那不会报错。
  const version = rows[0].version;
  const batch = rows.filter((r) => r.version === version);
  if (batch.length < DIST_METRICS.length) return EMPTY_DISTS;

  const cutpoints = { e: [] as bigint[], d7: [] as bigint[], d30: [] as bigint[] };
  for (const r of batch) {
    if (!DIST_METRICS.includes(r.metric as DistMetric)) continue;
    cutpoints[r.metric as DistMetric] = (r.cutpoints as string[]).map((s) => BigInt(s));
  }
  return { cutpoints, sampleSize: batch[0].sampleSize, version };
}

export interface BuildResult {
  version: number;
  sampleSize: number;
  /** 样本不够 `MIN_REFERENCE_SAMPLE` 时为 true —— 分布没建,整租户停「待观察」。 */
  insufficient: boolean;
}

/**
 * 重建参考分布,存成新版本。
 *
 * **旧版本保留** —— 分数要能复算就必须知道当时用的是哪一份(规格 §4.2 要求版本化)。
 *
 * 样本 = 本租户、关系时长 ≥ 30 天的玩家(规格:「数据完整且已有至少 30 天关系历史」)。
 * 少于 `MIN_REFERENCE_SAMPLE` 人时**不建**,返回 insufficient —— 让整租户停在
 * 「待观察」并在页面上说明是影子运行,而不是拿一份没意义的分布给人评级。
 */
export async function buildReferenceDists(tenant: Tenant, now: Date = new Date()): Promise<BuildResult> {
  const tz = tenantTzOffsetMin(tenant);
  const asOfKey = dayKeyOf(now, tz);

  const samples: Record<DistMetric, bigint[]> = { e: [], d7: [], d30: [] };
  let eligible = 0;

  await eachUserBatch(tenant.id, async (userIds) => {
    const raw = await loadRawMetrics({ tenantId: tenant.id, asOfKey, tzOffsetMin: tz, userIds });
    for (const m of raw.values()) {
      // 关系时长不够的人不进样本:他们的 30 天窗口本来就不完整,
      // 拿进来会把分布整体压低,让老玩家的排名虚高。
      if (m.relationshipDays === null || m.relationshipDays < OBSERVING_DAYS) continue;
      eligible++;
      samples.e.push(m.contribCents);
      samples.d7.push(m.deposit7Cents);
      samples.d30.push(m.deposit30Cents);
    }
  });

  const cuts = {
    e: cutpointsOf(samples.e),
    d7: cutpointsOf(samples.d7),
    d30: cutpointsOf(samples.d30),
  };

  // `cutpointsOf` 只拿正值建分布,所以三项各自的正值样本量可能不同;
  // **任一项建不出来就整批作废** —— 三项里少一项的话,那一项会退化成全员 0 分,
  // 而总分照样算得出来、看起来完全正常。
  const insufficient = DIST_METRICS.some((k) => cuts[k].length === 0);
  if (insufficient) {
    return { version: 0, sampleSize: eligible, insufficient: true };
  }

  const prev = await prisma.scoreReferenceDist.findFirst({
    where: { tenantId: tenant.id },
    orderBy: { version: 'desc' },
    select: { version: true },
  });
  const version = (prev?.version ?? 0) + 1;

  await prisma.scoreReferenceDist.createMany({
    data: DIST_METRICS.map((metric) => ({
      tenantId: tenant.id,
      metric,
      // JSON 无 BigInt —— 存最小单位整数**字符串**,与 ProfileSnapshot.metrics 同一处理。
      cutpoints: cuts[metric].map((v) => v.toString()),
      sampleSize: eligible,
      version,
    })),
  });

  return { version, sampleSize: eligible, insufficient: false };
}
