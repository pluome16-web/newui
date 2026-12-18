import 'server-only';
import type { DepositNetwork } from '@prisma/client';
import { prisma } from './prisma';
import { tenantById } from './tenant';
import { custodyView } from './custody';
import { thirdPartyReady, evidenceReady } from './reconChannelCapability';
import { dimensionOf, thirdPartySourceKeyOf, sourceKeyOf } from './chainEvidenceSpec';
import { latestRunAnyWindow, currentSourceHealthVerdict } from './reconEvidence';
import { cryptoReconNetworkOptions } from './cryptoReconRunsView';
import { channelLabel } from './reconBalanceSheetViewSpec';
import {
  parseSourceKey, sourceLabel, sourceHref, compareSources, isChainSource, successRatePct, failureReasonOf,
  sourceKeyStatus, quotaOfScanPlan,
  type SourceKind, type SourceDisplay, type SourceKeyStatus, type SourceQuota,
} from './reconSourceListSpec';

/**
 * **对账数据源 · 读层**(T18 第②段,战役「对账优化」,PRD §5.1 T1 页 ⑤)。`server-only`,**只读**,每条查询带 `tenantId`
 * (调用方只从会话取)。按租户参数设计:将来平台对账总览(T23)逐租户复用同一份。
 *
 * 两样东西:
 * ① {@link thirdPartyLastRunLine}「最近一轮实际数据源」—— 原是资金托管接口(`api/admin/custody/route.ts`)里的私有函数,
 *    T18 第②段**原样**搬到这里导出,托管接口与总览数据源块读同一份(托管页行为不变,E2E ⑫ 钉)。
 * ② {@link listTenantReconSources}「列出本租户全部数据源」—— 来源健康表里记过的每个数据源 ∪ 本站**已开启**的链上**应有**的
 *    数据源(有能力声明却从没尝试过的,显示「未启用」而不是不出现 —— 缺席与故障长得一样)。每行健不健康调
 *    `currentSourceHealthVerdict`(唯一判据),key 状态只取 `custodyView` 的布尔与来源标签,**key 原文不经过这里**。
 */

/**
 * 「最近一轮实际数据源」(T7b,D-523 第 9 条)—— 只对已实现第三方取数的链算(第①段 TRON/NILE,
 * 第②段起 EVM 三条也算),**读的是 `ReconRun` / `ReconSourceHealth`,不另存一份**(D-523 第 5 条
 * "一份口径")。没跑过 → `{ null, null }`;没实现第三方 → `null`;跑过 → 这一轮实际用的来源 + 如果是回落同源,附上第三方
 * 那一行来源健康表记的失败原因(不含 key 原文——`recordSourceAttempt` 的 `detail` 本就
 * 只存地址级文案,不含密钥)。
 *
 * 调用方:资金托管接口(托管页「最近一轮数据源」)· {@link listTenantReconSources}(总览数据源块第三方行)。
 */
export interface ThirdPartyLastRunLine { sourceKind: 'THIRD_PARTY' | 'SAME_SOURCE' | null; fallbackReason: string | null }

export async function thirdPartyLastRunLine(tenantId: string, network: DepositNetwork): Promise<ThirdPartyLastRunLine | null> {
  if (!thirdPartyReady(network)) return null;
  const run = await latestRunAnyWindow(tenantId, dimensionOf(network));
  if (!run) return { sourceKind: null, fallbackReason: null };
  if (run.sourceKind === 'THIRD_PARTY') return { sourceKind: 'THIRD_PARTY', fallbackReason: null };
  // SAME_SOURCE(或 null,理论不会发生——取数层总会表态):看第三方那一行来源健康表
  // 最近一次是不是失败,失败就把原因带出来给运营看("配了第三方、最近一轮实际用的是同源")。
  const health = await prisma.reconSourceHealth.findUnique({
    where: { tenantId_sourceKey: { tenantId, sourceKey: thirdPartySourceKeyOf(network) } },
  });
  const fallbackReason = health && health.outcome !== 'ok' ? health.detail : null;
  return { sourceKind: 'SAME_SOURCE' as const, fallbackReason };
}

export interface ReconSourceRow {
  sourceKey: string;
  kind: SourceKind;
  network: string | null;
  label: string;
  href: string | null;
  /** 唯一判据 `sourceHealthVerdict` 的三态;`degraded` = 黄(成功率 < 90% 或 24 小时没成功)。 */
  display: SourceDisplay;
  /** 判据给的原因(降级 / 未启用时有)。 */
  verdictReason: string | null;
  lastAttemptAt: Date | null;
  lastOkAt: Date | null;
  /** 近 7 日(与判据读同一批日计数)。`pct` 没有尝试时为 `null`。 */
  successRate7d: { attempts: number; successes: number; pct: number | null };
  failureReason: string | null;
  /** 只在 CHAIN 行:最近一轮 `CHAIN:<网络>` 的取数范围;其余 `null`。 */
  quota: SourceQuota | null;
  /** 只有「已配置 / 未配置 / 来源」;没有 key 这回事 = `null`。 */
  keyStatus: SourceKeyStatus;
  /** 只在第三方行:最近一轮实际用的是第三方还是回落同源(同托管页那一句)。 */
  lastRun: ThirdPartyLastRunLine | null;
}

/** 本租户**应有**的链上数据源:已开启的链里,能做链上取数的有同源一行,实现了第三方的再加第三方一行。 */
async function expectedChainSources(tenantId: string): Promise<string[]> {
  const nets = await cryptoReconNetworkOptions(tenantId);
  const out: string[] = [];
  for (const n of nets) {
    if (!n.enabled) continue;
    if (evidenceReady(n.network)) out.push(sourceKeyOf(n.network));
    if (thirdPartyReady(n.network)) out.push(thirdPartySourceKeyOf(n.network));
  }
  return out;
}

/** 列出本租户全部数据源(见文件头 ②)。`now` 只给测试注入。 */
export async function listTenantReconSources(tenantId: string, now: Date = new Date()): Promise<ReconSourceRow[]> {
  const [tenant, recorded, expected, sheetUnits] = await Promise.all([
    tenantById(tenantId),
    prisma.reconSourceHealth.findMany({ where: { tenantId }, select: { sourceKey: true } }),
    expectedChainSources(tenantId),
    prisma.reconBalanceSheet.groupBy({ by: ['channelKey', 'unit'], where: { tenantId } }),
  ]);
  if (!tenant) return [];
  const cv = custodyView(tenant);
  const flags = { tronApiKeySet: cv.tronApiKeySet, tronScanApiKeyOrigin: cv.tronScanApiKeyOrigin, etherscanApiKeyOrigin: cv.etherscanApiKeyOrigin };
  const sheetLabels = new Map(sheetUnits.map((g) => [g.channelKey, channelLabel(g.channelKey, g.unit)]));

  const keys = [...new Set([...recorded.map((r) => r.sourceKey), ...expected])];
  const chainRuns = new Map<string, Promise<unknown>>();
  const scanPlanOf = (network: string) => {
    let p = chainRuns.get(network);
    if (!p) { p = latestRunAnyWindow(tenantId, dimensionOf(network as DepositNetwork)).then((r) => r?.scanPlan ?? null); chainRuns.set(network, p); }
    return p;
  };

  const rows = await Promise.all(keys.map(async (sourceKey): Promise<ReconSourceRow> => {
    const p = parseSourceKey(sourceKey);
    const [{ health, verdict, recent }, scanPlan, lastRun] = await Promise.all([
      currentSourceHealthVerdict(tenantId, sourceKey, now),
      isChainSource(p.kind) && p.network ? scanPlanOf(p.network) : Promise.resolve(null),
      p.kind === 'chain_third' && p.network ? thirdPartyLastRunLine(tenantId, p.network as DepositNetwork) : Promise.resolve(null),
    ]);
    return {
      sourceKey, kind: p.kind, network: p.network,
      label: sourceLabel(p, sourceKey, p.kind === 'sheet' && p.object ? sheetLabels.get(p.object) ?? null : null),
      href: sourceHref(p),
      display: verdict.status,
      verdictReason: verdict.status === 'healthy' ? null : verdict.reason,
      lastAttemptAt: health?.lastAttemptAt ?? null,
      lastOkAt: health?.lastOkAt ?? null,
      successRate7d: { attempts: recent.attempts, successes: recent.successes, pct: successRatePct(recent.attempts, recent.successes) },
      failureReason: failureReasonOf(health),
      quota: quotaOfScanPlan(p.kind, scanPlan),
      keyStatus: sourceKeyStatus(p, flags),
      lastRun,
    };
  }));
  return rows.sort(compareSources);
}
