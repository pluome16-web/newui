import 'server-only';
import { prisma } from './prisma';
import {
  GAP_ANOMALY_CAP, GAP_ROUND_CAP, GAP_SETTLED_CAP, GAP_WINDOW_DAYS,
  foldReversalAnomalies, foldVendorGaps, gapWindow, reversalMetricRows,
  type GapOverflow, type ReversalAnomalyFact, type ReversalMetricRow, type SettledSource,
  type VendorGapRow, type VendorRoundFact,
} from './providerRoundGapSpec';
import { PROVIDER_CAPS, gameExtOf } from './providerCapabilities';
import { vendorSegmentOfPlatformCode } from './elitehubzReconcileSpec';
import { closesRound } from './pendingRoundsSpec';
import { providerLimitsFor } from './providerLimits';
import { lossAccrualDueAt } from './lossAccrualSpec';

/**
 * 「三方整局结算缺口」的**取数层**(只读,不写任何东西)。判定全在 `providerRoundGapSpec.ts`。
 *
 * PRD `docs/prd/2026-09-15-provider-loss-accrual.md` §3.5(推翻 `docs/prd/
 * 2026-09-04-growth-audit-fixes.md` §3.4 的旧口径,指针见该文件)。**T06 起接上补计**:
 * `payoutOnly` 厂牌的输局由 `lossAccrual.ts` 补发结算事件,本面板同时反映覆盖情况,
 * 不再是「只度量,不动判据」。
 *
 * ## 规模与索引(继承自 T07 原实现,未变)
 *
 * `AnalyticsEvent` 是全平台事件表,「找不到对应结算事件的局」是反连接查询,天然贵。
 * 三条兑现,详见 T07 原始批注(git blame):
 * ① 带时间窗:局侧 `createdAt ∈ [now−7d, now)`,事件侧 `occurredAt ≥ now−7d`;
 * ② 局侧走 `ProviderTransaction_tenantId_createdAt_idx`,事件侧走
 *    `AnalyticsEvent_tenantId_type_occurredAt_idx`——两侧都实测过(2026-09-04);
 * ③ 跨租户不合并查询:逐租户各跑一次,平台视图再把结果加起来。
 *
 * ── 天花板(明写,别当它无限)────────────────────────────────────────────
 * `GAP_ROUND_CAP` = 5 万局,`GAP_SETTLED_CAP` = 20 万条事件。任一侧越界 → 不出数
 * (见 spec 里 `GAP_ROUND_CAP` 那段注释)。
 * ── 时间边界必须写 `::timestamptz AT TIME ZONE 'UTC'`(别删)────────────────
 * `createdAt` / `occurredAt` 在库里是不带时区的 timestamp,裸绑 JS Date 会被 Postgres
 * 按会话时区渲染再比较,边界整整偏 8 小时且零报错(`test/reportTz.test.ts` 扫全仓钉着)。
 *
 * 页面每 15 秒自动刷新,但**这个面板不挂在那条轮询上**(客户端只在首次加载与手动刷新时取),
 * 再加一层 60 秒进程内缓存 —— 否则多开几个后台窗口就是每 15 秒一轮全窗口扫描。
 */

export interface CoverageGapView {
  windowDays: number;
  /** ISO 串,给界面显示"算的是哪一段"。 */
  from: string;
  vendors: Array<{
    provider: string; vendor: string | null;
    totalRounds: number; realtimeSettled: number; lossAccrued: number;
    pending: number; preLaunchExpired: number; stillGap: number;
    latePayoutAfterAccrual: number; counterpartyMismatch: number;
    gapBetCents: string;
  }>;
  reversal: ReversalMetricRow[];
  reversalEvents: number;
  /** 非 null = 数据量超出扫描上限,**本次不出数**(见 spec 里 `GAP_ROUND_CAP` 那段)。 */
  overflow: GapOverflow;
  /** 取数失败(库不通等)。失败要说出来,不能显示成"零缺口"。 */
  error: string | null;
}

interface RoundRow {
  provider: string; userId: string; gameCode: string | null; roundRef: string;
  betCents: bigint; refundCents: bigint; roundSettleTime: Date | null;
  txRefs: string[]; types: string[]; createdAts: Date[]; firstBetAt: Date;
}

/** 一个租户的局侧事实。**SQL 只做聚合投影,不做判定** —— 「什么算缺口」全在 spec 里。 */
async function roundFactsOf(tenantId: string, from: Date): Promise<RoundRow[]> {
  return prisma.$queryRaw<RoundRow[]>`
    SELECT t.provider, t."userId", t."gameCode", t."roundRef",
      COALESCE(SUM(t.amount) FILTER (WHERE t.type = 'BET'), 0)::bigint    AS "betCents",
      COALESCE(SUM(t.amount) FILTER (WHERE t.type = 'REFUND'), 0)::bigint AS "refundCents",
      MAX(t."roundSettleTime")                                            AS "roundSettleTime",
      array_agg(t."txRef" ORDER BY t."createdAt" ASC)                     AS "txRefs",
      array_agg(t.type ORDER BY t."createdAt" ASC)                        AS "types",
      array_agg(t."createdAt" ORDER BY t."createdAt" ASC)                 AS "createdAts",
      MIN(t."createdAt") FILTER (WHERE t.type = 'BET')                    AS "firstBetAt"
    FROM "ProviderTransaction" t
    WHERE t."tenantId" = ${tenantId}
      AND t."createdAt" >= ${from}::timestamptz AT TIME ZONE 'UTC'
      AND t."roundRef" IS NOT NULL
    GROUP BY t.provider, t."userId", t."gameCode", t."roundRef"
    HAVING COUNT(*) FILTER (WHERE t.type = 'BET') > 0
    LIMIT ${GAP_ROUND_CAP + 1}`;
}

interface SettledRow { txRef: string | null; source: string | null; occurredAt: Date }

/** 一个租户窗口内所有整局结算事件的 (txRef, source, occurredAt)。**不截断** ——
 *  少一条就多一个假缺口。 */
async function settledEventsOf(tenantId: string, from: Date): Promise<SettledRow[]> {
  return prisma.$queryRaw<SettledRow[]>`
    SELECT e.payload->>'txRef' AS "txRef", e.payload->>'source' AS "source", e."occurredAt" AS "occurredAt"
    FROM "AnalyticsEvent" e
    WHERE e."tenantId" = ${tenantId}
      AND e.type = 'round.settled'
      AND e."occurredAt" >= ${from}::timestamptz AT TIME ZONE 'UTC'
    LIMIT ${GAP_SETTLED_CAP + 1}`;
}

/** 一个租户 EliteHubz 的对方注单结果(第二份账,只读展示,D-254 红线:不进任何发放判定)。
 *  键 = `userId|gameCode(原始厂商码)|roundRef`。 */
async function eliteHubzOrderResultsOf(tenantId: string, from: Date): Promise<Map<string, string | null>> {
  const rows = await prisma.providerBetOrder.findMany({
    where: { tenantId, provider: 'elitehubz', betTime: { gte: from } },
    select: { userId: true, gameCode: true, roundRef: true, result: true },
  });
  const map = new Map<string, string | null>();
  for (const r of rows) map.set(`${r.userId}|${r.gameCode}|${r.roundRef}`, r.result);
  return map;
}

const TTL_MS = 60_000;
const cache = new Map<string, { at: number; view: CoverageGapView }>();

/**
 * @param tenantIds 平台视图传全部租户,租户视图传自己一个。
 *        **调用方必须从会话推出这个清单**,不许从请求里取(隔离铁律)。
 */
export async function coverageGapView(tenantIds: string[], now = new Date()): Promise<CoverageGapView> {
  const key = [...tenantIds].sort().join(',');
  const hit = cache.get(key);
  if (hit && now.getTime() - hit.at < TTL_MS) return hit.view;

  const { from } = gapWindow(now);
  const base = { windowDays: GAP_WINDOW_DAYS, from: from.toISOString() };

  let view: CoverageGapView;
  try {
    const providers = Object.keys(PROVIDER_CAPS);
    // 各供应商自己的悬单判定小时数与上线水位——平台级,不按租户覆盖。一次取全,
    // 逐租户循环时复用(判据同源,不许各算一遍)。
    const pendingHours = new Map<string, number>();
    for (const p of providers) pendingHours.set(p, (await providerLimitsFor(null, p)).pendingRoundHours);
    const since = await providerLossAccrualSince();

    const facts: VendorRoundFact[] = [];
    const anomalies: ReversalAnomalyFact[] = [];
    let overflow: GapOverflow = null;

    for (const tenantId of tenantIds) {
      const [rounds, settled, ehResults, a] = await Promise.all([
        roundFactsOf(tenantId, from),
        settledEventsOf(tenantId, from),
        eliteHubzOrderResultsOf(tenantId, from),
        anomalyFactsOf(tenantId, from),
      ]);
      if (rounds.length > GAP_ROUND_CAP) overflow ??= 'rounds';
      if (settled.length > GAP_SETTLED_CAP) overflow ??= 'settled';
      if (a.length > GAP_ANOMALY_CAP) overflow ??= 'anomalies';
      anomalies.push(...a);
      if (overflow) continue; // 已越界:不必再折算这个租户,省下面的工作

      const settledByTxRef = new Map<string, Array<{ source: SettledSource; occurredAt: Date }>>();
      for (const s of settled) {
        if (!s.txRef) continue;
        const source: SettledSource = s.source === 'backfill' || s.source === 'lossAccrual' ? s.source : 'realtime';
        const arr = settledByTxRef.get(s.txRef) ?? [];
        arr.push({ source, occurredAt: s.occurredAt });
        settledByTxRef.set(s.txRef, arr);
      }

      for (const r of rounds) {
        const netBetCents = r.betCents - r.refundCents;
        const vendor = vendorSegmentOfPlatformCode(r.gameCode);
        const matches = r.txRefs.flatMap((t) => settledByTxRef.get(t) ?? []);
        const settledSources = new Set(matches.map((m) => m.source));

        let latePayoutAfterAccrual = false;
        let counterpartyStillOpen: boolean | null = null;
        if (settledSources.has('lossAccrual')) {
          const accrualAt = Math.min(...matches.filter((m) => m.source === 'lossAccrual').map((m) => m.occurredAt.getTime()));
          // 「算不算下文」只问 `closesRound`(T08 · D-286):补计之后又来一笔 BetNSettle,同样是对方又结了一次。
          latePayoutAfterAccrual = r.types.some((type, i) => closesRound({ type, txRef: r.txRefs[i] }) && r.createdAts[i].getTime() > accrualAt);
          if (r.provider === 'elitehubz') {
            const ext = r.gameCode ? gameExtOf('elitehubz', r.gameCode) : '';
            const result = ehResults.get(`${r.userId}|${ext}|${r.roundRef}`);
            // 未拉到过(undefined)与拉到但非 Complete 都算「仍非 Complete」——只读核对,
            // 不阻止补计(D-254)。
            counterpartyStillOpen = result === undefined || (result ?? '').trim().toLowerCase() !== 'complete';
          }
        }

        const dueAt = settledSources.size === 0
          ? lossAccrualDueAt({ roundSettleTime: r.roundSettleTime, firstBetAt: r.firstBetAt }, pendingHours.get(r.provider) ?? 24)
          : r.firstBetAt; // 已结算的局这个值不参与判定,占位即可

        facts.push({
          provider: r.provider, vendor, firstBetAt: r.firstBetAt, dueAt,
          netBetCents: netBetCents > 0n ? netBetCents : 0n,
          settledSources, latePayoutAfterAccrual, counterpartyStillOpen,
        });
      }
    }

    const totals = foldReversalAnomalies(anomalies);
    const cutoffOf = (provider: string) => new Date(now.getTime() - (pendingHours.get(provider) ?? 24) * 3_600_000);
    const sinceOf = () => since; // 上线水位是全局单值(SystemState 键不按供应商拆)

    view = {
      ...base,
      vendors: overflow ? [] : foldVendorGaps(facts, now, cutoffOf, sinceOf).map(serialize),
      reversal: overflow ? [] : reversalMetricRows(totals),
      reversalEvents: overflow ? 0 : totals.events,
      overflow,
      error: null,
    };
  } catch (e) {
    // **失败要说出来**:catch 之后返回空数组的话,页面会把"查不到"画成"零缺口"。
    view = { ...base, vendors: [], reversal: [], reversalEvents: 0, overflow: null, error: e instanceof Error ? e.message : String(e) };
  }

  cache.set(key, { at: now.getTime(), view });
  return view;
}

/** 一个租户窗口内的冲正留痕(D-5 那三个数的来源,口径未变)。 */
async function anomalyFactsOf(tenantId: string, from: Date): Promise<ReversalAnomalyFact[]> {
  const rows = await prisma.analyticsEvent.findMany({
    where: { tenantId, type: 'reversal.anomaly', occurredAt: { gte: from } },
    select: { payload: true },
    take: GAP_ANOMALY_CAP + 1,
  });
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return rows.map((r) => {
    const p = (r.payload ?? {}) as Record<string, unknown>;
    return {
      effectFailures: num(p.effectFailures),
      rebateLegacySkipped: num(p.rebateLegacySkipped),
      rebateLateAfterDailySettle: num(p.rebateLateAfterDailySettle),
      // v1 老事件没有这个字段 → 0(那时还没有按天佣金)
      referralLateAfterDailySettle: num(p.referralLateAfterDailySettle),
    };
  });
}

/** 补计任务的上线水位(平台级单值,不按租户)。首跑之前(还没有这一行)返回 `null` ——
 *  此时缺口面板全部未结算局落「仍缺口」(spec 的 `sinceOf` 语义,见文件头)。 */
async function providerLossAccrualSince(): Promise<Date | null> {
  const row = await prisma.systemState.findUnique({ where: { key: 'provider-loss-accrual:since' } });
  const t = row?.value ? Date.parse(row.value) : NaN;
  return Number.isFinite(t) ? new Date(t) : null;
}

function serialize(r: VendorGapRow) {
  return {
    provider: r.provider, vendor: r.vendor,
    totalRounds: r.totalRounds, realtimeSettled: r.realtimeSettled, lossAccrued: r.lossAccrued,
    pending: r.pending, preLaunchExpired: r.preLaunchExpired, stillGap: r.stillGap,
    latePayoutAfterAccrual: r.latePayoutAfterAccrual, counterpartyMismatch: r.counterpartyMismatch,
    gapBetCents: r.gapBetCents.toString(),
  };
}

/** 测试与本地排查用:清掉进程内缓存。 */
export function __clearCoverageGapCache() { cache.clear(); }
