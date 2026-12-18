import 'server-only';
import type { DepositNetwork, ReconRunTrigger, ReconSourceKind } from '@prisma/client';
import { prisma } from './prisma';
import { tenantById } from './tenant';
import { liveNetworks } from './custody';
import { UNCLOSED_RECON_EXCEPTION_STATUSES } from './reconExceptionSpec';
import { latestRunPerWindowTrigger, reconRunState, reconRunCoverage, openCircuitKeys, type ReconRunState } from './reconRunsViewSpec';
import { networkConfig } from './networks';
import { dimensionOf as chainDimensionOf } from './chainEvidenceSpec';
import { contractKey } from './cryptoBalanceScreenSpec';
import {
  CRYPTO_RUN_DIMENSIONS, CRYPTO_RUN_NETWORKS, cryptoRunDimension, cryptoExceptionDimensionsOf, exceptionChainRef,
  exceptionBelongsToTab, cryptoRunCountLabels, cryptoNetworkLabel, type CryptoRunDimension, type CountLabels, type CryptoNetworkOption,
  latestChainRunByCell, runCellKey, scanRangeOf, type ScanRange,
  latestObservationPerFact, d04DoubtItemOf, d04FrozenItemOf, frozenDedupeKeyPrefix,
  type D04ItemSection, type D04DoubtItem, type D04FrozenItem,
} from './cryptoReconRunsViewSpec';

/**
 * **加密渠道对账页 · 充值 / 提现 / 归集 / 地址余额与冻结四个页签的读侧**(T9a,战役「对账优化」,台账 D-569)。`server-only`。
 *
 * **只读现成表,不另算判定**:四个数、覆盖率、数据源、核不了原因都是 D01–D04 那一轮落进 `ReconRun` 的;熔断读
 * `ReconCircuitBreak`;未关闭差错单数读 `ReconException`(按去重键 / 订单 / 提现归到链,见 `exceptionChainRef`)。
 * 取最新 / 标签态 / 覆盖率 / 熔断判法与法币页签同一份(`reconRunsViewSpec.ts`)。
 *
 * 每条查询都带 `tenantId`(调用方只从会话取,不信传参)。按日期区间取、不截断(区间上限 62 天,由接口校验)。
 */

export interface OpenExceptionCount { dimension: string; kind: string; count: number }

export interface CryptoRunRowView {
  runId: string;
  windowDate: string;
  trigger: ReconRunTrigger;
  /** 这个 (窗口, 轮次) 一共落过几行结论(页面只显示最新一行)。 */
  runsInCell: number;
  finishedAt: Date;
  sourceKind: ReconSourceKind | null;
  consistentCount: number;
  mismatchCount: number;
  unresolvableCount: number;
  pendingCount: number;
  expectedCount: number | null;
  scannedCount: number | null;
  coveragePercent: number | null;
  unresolvableReason: string | null;
  error: string | null;
  circuitOpen: boolean;
  state: ReconRunState;
  /** 该窗口**本链**的未关闭差错单(D01 页签另含同一轮 D20 订单账本闭合的单,D02 页签另含 D20 提现的单)。 */
  openExceptions: OpenExceptionCount[];
  /** 取数范围(T9b):同 (窗口日, 轮次) 最新一行 `CHAIN:<网络>` 取数行的 `scanPlan`;四态见 `cryptoReconRunsViewSpec.ScanRange`。 */
  scanRange: ScanRange;
}

export interface CryptoRunsView {
  dimension: CryptoRunDimension;
  network: DepositNetwork;
  networkLabel: string;
  from: string;
  to: string;
  /** 窗口日按租户日界切(分钟,UTC+8 = 480);页面区间条上的说明读它。 */
  tzOffsetMin: number;
  /** 四个计数列的表头;`null` = 沿用通用四词(一致 / 不一致 / 核不了 / 待判)。D04 含义不同,见 `cryptoReconRunsViewSpec`。 */
  countLabels: CountLabels | null;
  rows: CryptoRunRowView[];
}

/**
 * 网络选择的选项:本租户启用的链(`custody.liveNetworks`,与定时核对扫哪几条链同一个函数),再补上**库里有加密结论、
 * 但此刻没启用**的链(停用前的结论不许因为停用就看不到)。顺序按链注册表。
 */
export async function cryptoReconNetworkOptions(tenantId: string): Promise<CryptoNetworkOption[]> {
  const tenant = await tenantById(tenantId);
  const live = new Set<DepositNetwork>(tenant ? liveNetworks(tenant) : []);
  const allDims = CRYPTO_RUN_DIMENSIONS.flatMap((d) => CRYPTO_RUN_NETWORKS.map((n) => cryptoRunDimension(d, n)));
  const withRuns = await prisma.reconRun.groupBy({ by: ['dimension'], where: { tenantId, dimension: { in: allDims } } });
  const hasRuns = new Set(withRuns.map((r) => r.dimension.slice(r.dimension.indexOf(':') + 1)));
  return CRYPTO_RUN_NETWORKS
    .filter((n) => live.has(n) || hasRuns.has(n))
    .map((n) => ({ network: n, label: cryptoNetworkLabel(n), enabled: live.has(n) }));
}

/** 未关闭差错单按 (窗口日, 维度, 细类) 计数,只数**本链**的。 */
async function openExceptionsByWindow(
  tenantId: string, dimension: CryptoRunDimension, network: DepositNetwork, from: string, to: string,
): Promise<Map<string, OpenExceptionCount[]>> {
  const rows = await prisma.reconException.findMany({
    where: {
      tenantId, dimension: { in: cryptoExceptionDimensionsOf(dimension) },
      windowDay: { gte: from, lte: to }, status: { in: [...UNCLOSED_RECON_EXCEPTION_STATUSES] },
    },
    select: { dimension: true, kind: true, windowDay: true, dedupeKey: true },
  });
  const mine = rows
    .map((r) => ({ r, ref: exceptionChainRef(r.dedupeKey) }))
    .filter((x) => exceptionBelongsToTab(dimension, x.r.dimension, x.ref));
  const orderIds = [...new Set(mine.flatMap((x) => (x.ref?.kind === 'order' ? [x.ref.id] : [])))];
  const withdrawalIds = [...new Set(mine.flatMap((x) => (x.ref?.kind === 'withdrawal' ? [x.ref.id] : [])))];
  const [orders, withdrawals] = await Promise.all([
    orderIds.length
      ? prisma.depositOrder.findMany({ where: { tenantId, id: { in: orderIds } }, select: { id: true, network: true } })
      : Promise.resolve([]),
    withdrawalIds.length
      ? prisma.transaction.findMany({ where: { tenantId, id: { in: withdrawalIds }, type: 'WITHDRAWAL' }, select: { id: true, network: true } })
      : Promise.resolve([]),
  ]);
  const orderNet = new Map(orders.map((o) => [o.id, o.network]));
  const withdrawalNet = new Map(withdrawals.map((w) => [w.id, w.network]));
  const netOf = (ref: NonNullable<(typeof mine)[number]['ref']>): DepositNetwork | null => {
    if (ref.kind === 'network') return ref.network;
    if (ref.kind === 'order') return orderNet.get(ref.id) ?? null;
    return withdrawalNet.get(ref.id) ?? null;
  };

  const out = new Map<string, Map<string, OpenExceptionCount>>();
  for (const { r, ref } of mine) {
    if (!r.windowDay || !ref || netOf(ref) !== network) continue;
    const perWindow = out.get(r.windowDay) ?? new Map<string, OpenExceptionCount>();
    const k = `${r.dimension}|${r.kind}`;
    const cur = perWindow.get(k) ?? { dimension: r.dimension, kind: r.kind, count: 0 };
    cur.count++;
    perWindow.set(k, cur);
    out.set(r.windowDay, perWindow);
  }
  return new Map([...out].map(([w, m]) => [w, [...m.values()].sort((a, b) => (a.dimension + a.kind).localeCompare(b.dimension + b.kind))]));
}

export async function cryptoReconRunsView(
  tenantId: string, q: { dimension: CryptoRunDimension; network: DepositNetwork; from: string; to: string; tzOffsetMin: number },
): Promise<CryptoRunsView> {
  const { dimension, network, from, to, tzOffsetMin } = q;
  const runDimension = cryptoRunDimension(dimension, network);

  const [runs, breaks, open, chainRuns] = await Promise.all([
    prisma.reconRun.findMany({
      where: { tenantId, dimension: runDimension, windowDate: { gte: from, lte: to } },
      select: {
        id: true, windowDate: true, trigger: true, finishedAt: true, sourceKind: true,
        consistentCount: true, mismatchCount: true, unresolvableCount: true, pendingCount: true,
        expectedCount: true, scannedCount: true, unresolvableReason: true, error: true,
      },
    }),
    prisma.reconCircuitBreak.findMany({
      where: { tenantId, dimension: runDimension, windowDate: { gte: from, lte: to } },
      select: { id: true, windowDate: true, trigger: true, status: true, createdAt: true },
    }),
    openExceptionsByWindow(tenantId, dimension, network, from, to),
    // 取数范围只落在 `CHAIN:<网络>` 取数行上(T9b);同一区间、同一租户、同一条链,读侧按格关联最新一行。
    prisma.reconRun.findMany({
      where: { tenantId, dimension: chainDimensionOf(network), windowDate: { gte: from, lte: to } },
      select: { id: true, windowDate: true, trigger: true, finishedAt: true, scanPlan: true },
    }),
  ]);
  const openBreaks = openCircuitKeys(breaks);
  const chainByCell = latestChainRunByCell(chainRuns);

  const rows: CryptoRunRowView[] = latestRunPerWindowTrigger(runs).map(({ latest: r, runs: n }) => {
    const circuitOpen = openBreaks.has(`${r.windowDate}|${r.trigger}`);
    return {
      runId: r.id, windowDate: r.windowDate, trigger: r.trigger, runsInCell: n, finishedAt: r.finishedAt, sourceKind: r.sourceKind,
      consistentCount: r.consistentCount, mismatchCount: r.mismatchCount, unresolvableCount: r.unresolvableCount, pendingCount: r.pendingCount,
      expectedCount: r.expectedCount, scannedCount: r.scannedCount, coveragePercent: reconRunCoverage(r.expectedCount, r.scannedCount),
      unresolvableReason: r.unresolvableReason, error: r.error,
      circuitOpen, state: reconRunState(r, circuitOpen),
      openExceptions: open.get(r.windowDate) ?? [],
      scanRange: scanRangeOf(chainByCell.get(runCellKey(r.windowDate, r.trigger))),
    };
  });

  return {
    dimension, network, networkLabel: cryptoNetworkLabel(network), from, to, tzOffsetMin,
    countLabels: cryptoRunCountLabels(dimension), rows,
  };
}

// ══ 地址余额与冻结页签的展开明细(T9b)══════════════════════════════════════════════════════════

export interface D04ItemsPage<T> { section: D04ItemSection; network: DepositNetwork; windowDate: string; page: number; pageSize: number; total: number; items: T[] }

/** 本链代币的精度(按合约归一后对上;认不出的合约 = 精度未知,页面显示最小单位)。 */
function decimalsLookup(network: DepositNetwork): (contract: string) => number | null {
  const family = networkConfig(network).family === 'TRON' ? 'TRON' : 'EVM';
  const map = new Map(networkConfig(network).tokens.map((t) => [contractKey(t.contract, family), t.decimals]));
  return (contract) => map.get(contractKey(contract, family)) ?? null;
}

/**
 * 某 (网络, 窗口日) 的覆盖存疑地址 × 代币。读 `ReconObservation`(维度 `D04:<网络>`、本窗口日),同一事实键只留最新一条,
 * 按事实键排序后分页 —— 先只取键与时刻算出总数和这一页的 id,再取这一页的原样数据(不截断,总数照实给)。
 */
export async function cryptoD04DoubtItems(
  tenantId: string, q: { network: DepositNetwork; windowDate: string; page: number; pageSize: number },
): Promise<D04ItemsPage<D04DoubtItem>> {
  const dimension = cryptoRunDimension('D04', q.network);
  const keys = await prisma.reconObservation.findMany({
    where: { tenantId, dimension, windowDate: q.windowDate },
    select: { id: true, factKey: true, observedAt: true },
  });
  const latest = latestObservationPerFact(keys);
  const pageIds = latest.slice((q.page - 1) * q.pageSize, q.page * q.pageSize).map((r) => r.id);
  const rows = pageIds.length
    ? await prisma.reconObservation.findMany({ where: { tenantId, id: { in: pageIds } }, select: { id: true, factKey: true, observedAt: true, raw: true } })
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const decimalsOf = decimalsLookup(q.network);
  return {
    section: 'doubt', network: q.network, windowDate: q.windowDate, page: q.page, pageSize: q.pageSize, total: latest.length,
    items: pageIds.flatMap((id) => { const r = byId.get(id); return r ? [d04DoubtItemOf(r, decimalsOf)] : []; }),
  };
}

/**
 * 本链此刻**未关闭**的 `token_frozen` 单(一张 = 一个地址 × 代币)。**不按窗口日筛**:冻结是「此刻」的状态,次日仍冻结只累加
 * 复现、不另建单(`cryptoBalanceScreen.ts`),按窗口日筛会让第二天起的行看不到它。按建单时刻倒序分页。
 */
export async function cryptoD04FrozenItems(
  tenantId: string, q: { network: DepositNetwork; windowDate: string; page: number; pageSize: number },
): Promise<D04ItemsPage<D04FrozenItem>> {
  const where = {
    tenantId, dimension: 'D04', kind: 'token_frozen', status: { in: [...UNCLOSED_RECON_EXCEPTION_STATUSES] },
    dedupeKey: { startsWith: frozenDedupeKeyPrefix(q.network) },
  };
  const [total, rows] = await Promise.all([
    prisma.reconException.count({ where }),
    prisma.reconException.findMany({
      where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
      select: { id: true, status: true, windowDay: true, theirsSnapshot: true, createdAt: true },
    }),
  ]);
  const decimalsOf = decimalsLookup(q.network);
  return {
    section: 'frozen', network: q.network, windowDate: q.windowDate, page: q.page, pageSize: q.pageSize, total,
    items: rows.map((r) => d04FrozenItemOf(r, decimalsOf)),
  };
}
