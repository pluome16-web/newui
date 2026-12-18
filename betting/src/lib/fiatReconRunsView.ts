import 'server-only';
import type { ReconRunTrigger, ReconSourceKind, Tenant } from '@prisma/client';
import { prisma } from './prisma';
import type { FiatChannelAdapter } from './fiatChannelAdapter';
import { SGPAY_FIAT_ADAPTER } from './fiatAdapters/sgpay';
import { sgpayPlayerChannels, sgpayView } from './fiatPay';
import { d05RunDimension } from './fiatReconSpec';
import { d06RunDimension, d06DedupeKey, dailySnapshots, addChannelDays, judgeBalanceWindow } from './fiatBalanceSpec';
import { d21RunDimension } from './fiatFeeSpec';
import { balanceSnapshotsFrom } from './reconEvidence';
import { windowOurs } from './fiatBalanceRecon';
import { UNCLOSED_RECON_EXCEPTION_STATUSES } from './reconExceptionSpec';
import { latestRunPerWindowTrigger, fiatRunState, fiatRunCoverage, type FiatRunDimension, type FiatRunState } from './fiatReconRunsViewSpec';
import { openCircuitKeys } from './reconRunsViewSpec';

/**
 * **法币渠道对账页 · 逐笔复核 / 余额粗核 / 费率核对三个页签的读侧**(T11b,战役「对账优化」,台账 D-550)。`server-only`。
 *
 * **只读现成表,不另算判定**:四个数、覆盖率、数据源、核不了原因都是 D05 / D06 / D21 那一轮落进 `ReconRun` 的;
 * 熔断读 `ReconCircuitBreak`;未关闭差错单数读 `ReconException`;D06 的两端快照读 `ChannelBalanceSnapshot`,
 * 「期间我方应得」调 D06 判定用的同一个函数(`fiatBalanceRecon.windowOurs`),差额 / 容差调同一个纯函数
 * (`fiatBalanceSpec.judgeBalanceWindow`)—— 页面上的数与判定时用的数是同一个来源。
 *
 * 每条查询都带 `tenantId`(调用方只从会话取,不信传参)。
 */

/** 未关闭差错单:按 (维度, 细类) 计数。 */
export interface OpenExceptionCount { dimension: string; kind: string; count: number }

export interface FiatBalanceWindowView {
  /** 窗口起点快照(窗口日当天那张);缺 = `null`。 */
  prev: { snapshotDate: string; takenAt: Date; balanceMinor: bigint } | null;
  /** 窗口终点快照(次日那张);缺 = `null`。 */
  next: { snapshotDate: string; takenAt: Date; balanceMinor: bigint } | null;
  /** 两端快照都在时:期间入账笔数与 Σ实付 / Σ手续费 / Σ(实付 − 手续费)(只含两者都已知的单)。 */
  ours: { count: number; paidMinor: bigint; feeMinor: bigint; netMinor: bigint; unknownCount: number } | null;
  /** 对方余额变化 = 终点 − 起点。 */
  theirsDeltaMinor: bigint | null;
  /** 差额 = 我方应得 − 对方变化(与判定同一方向:正 = 对方余额少了);有单笔实付 / 手续费未知时 `null`。 */
  diffMinor: bigint | null;
  toleranceMinor: bigint | null;
  /** 两端快照都在时:窗口内**此刻**已生效的商户出金登记合计(T10e,与判定同一个 `windowOurs`)。 */
  merchantWithdrawnMinor: bigint | null;
}

export interface FiatRunRowView {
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
  state: FiatRunState;
  /** 该窗口该维度的未关闭差错单(D05 页签另含同一轮 D20 账本闭合建的单)。 */
  openExceptions: OpenExceptionCount[];
  balance?: FiatBalanceWindowView;
}

export interface FiatRunsView {
  dimension: FiatRunDimension;
  channel: string;
  currency: string;
  from: string;
  to: string;
  rows: FiatRunRowView[];
  /** 仅费率核对页签:在用(玩家下单能选到)但没配合同价的子通道。`applicable = false` = 这个通道没有子通道合同价这回事。 */
  missingContractFee?: { applicable: boolean; subChannels: { code: string; name: string }[] };
}

/**
 * 通道 → 「在用但没配合同价的子通道」。子通道与合同价存在通道自己的配置里(SGPay:`tenant.config.fiatPay.sgpay`),
 * 读法各通道不同,所以按通道登记;新通道接入费率核对时在这里补一行,没登记的通道返回 `applicable: false`。
 * 「在用」= 玩家下单能选到(SGPay 启用 + 子通道开着),口径与玩家端通道清单同一个函数。
 */
const CONTRACT_FEE_GAPS: Record<string, (tenant: Tenant) => { code: string; name: string }[]> = {
  [SGPAY_FIAT_ADAPTER.channel]: (tenant) => {
    const configured = new Set(Object.keys(sgpayView(tenant).contractFees));
    return sgpayPlayerChannels(tenant).filter((c) => !configured.has(c.code)).map((c) => ({ code: c.code, name: c.name }));
  },
};

function runDimensionOf(dimension: FiatRunDimension, channel: string): string {
  switch (dimension) {
    case 'D05': return d05RunDimension(channel);
    case 'D06': return d06RunDimension(channel);
    case 'D21': return d21RunDimension(channel);
  }
}

/** 这个页签要数哪几个维度的差错单。D05 那一轮的四个数里含 D20(已入账单的账本闭合),所以一并数。 */
function exceptionDimensionsOf(dimension: FiatRunDimension): string[] {
  switch (dimension) {
    case 'D05': return ['D05', 'D20'];
    case 'D06': return ['D06'];
    case 'D21': return ['D21'];
  }
}

/** 未关闭差错单按 (窗口日, 维度, 细类) 计数,只数**本通道**的:D05 / D20 / D21 按单号回到本通道的法币单;D06 按去重键(含通道)。 */
async function openExceptionsByWindow(
  tenantId: string, dimension: FiatRunDimension, channel: string, from: string, to: string,
): Promise<Map<string, OpenExceptionCount[]>> {
  const rows = await prisma.reconException.findMany({
    where: {
      tenantId, dimension: { in: exceptionDimensionsOf(dimension) },
      windowDay: { gte: from, lte: to }, status: { in: [...UNCLOSED_RECON_EXCEPTION_STATUSES] },
    },
    select: { dimension: true, kind: true, windowDay: true, orderId: true, dedupeKey: true },
  });
  let keep: (r: (typeof rows)[number]) => boolean;
  if (dimension === 'D06') {
    keep = (r) => !!r.windowDay && (r.dedupeKey === d06DedupeKey('balance_up', channel, r.windowDay) || r.dedupeKey === d06DedupeKey('balance_down', channel, r.windowDay));
  } else {
    const orderIds = [...new Set(rows.map((r) => r.orderId).filter((x): x is string => !!x))];
    const mine = orderIds.length
      ? new Set((await prisma.depositOrder.findMany({
        where: { tenantId, id: { in: orderIds }, method: 'FIAT', channel }, select: { id: true },
      })).map((o) => o.id))
      : new Set<string>();
    keep = (r) => !!r.orderId && mine.has(r.orderId);
  }
  const out = new Map<string, Map<string, OpenExceptionCount>>();
  for (const r of rows) {
    if (!r.windowDay || !keep(r)) continue;
    const perWindow = out.get(r.windowDay) ?? new Map<string, OpenExceptionCount>();
    const k = `${r.dimension}|${r.kind}`;
    const cur = perWindow.get(k) ?? { dimension: r.dimension, kind: r.kind, count: 0 };
    cur.count++;
    perWindow.set(k, cur);
    out.set(r.windowDay, perWindow);
  }
  return new Map([...out].map(([w, m]) => [w, [...m.values()].sort((a, b) => (a.dimension + a.kind).localeCompare(b.dimension + b.kind))]));
}

/** 每个 (窗口, 轮次) 最新一条熔断记录是不是还开着(OPEN = 等运营放行 / 重跑)。 */
async function openCircuitBreaks(tenantId: string, runDimension: string, from: string, to: string): Promise<Set<string>> {
  // 「最新一条还开着」的判法在通用层(T9a:加密渠道对账页读同一个函数)。
  return openCircuitKeys(await prisma.reconCircuitBreak.findMany({
    where: { tenantId, dimension: runDimension, windowDate: { gte: from, lte: to } },
    select: { id: true, windowDate: true, trigger: true, status: true, createdAt: true },
  }));
}

async function balanceViews(tenantId: string, adapter: FiatChannelAdapter, windows: string[]): Promise<Map<string, FiatBalanceWindowView>> {
  const out = new Map<string, FiatBalanceWindowView>();
  if (windows.length === 0) return out;
  const off = adapter.dayCutOffsetMin;
  const earliest = [...windows].sort()[0];
  const snaps = dailySnapshots((await balanceSnapshotsFrom(tenantId, adapter.channel, earliest))
    .map((r) => ({ snapshotDate: r.snapshotDate, takenAt: r.takenAt, balanceMinor: r.balanceMinor })));
  for (const d of windows) {
    const prev = snaps.get(d) ?? null;
    const next = snaps.get(addChannelDays(d, 1, off)) ?? null;
    const view: FiatBalanceWindowView = { prev, next, ours: null, theirsDeltaMinor: null, diffMinor: null, toleranceMinor: null, merchantWithdrawnMinor: null };
    if (prev && next) {
      const o = await windowOurs(tenantId, adapter, prev.takenAt, next.takenAt);
      view.ours = { count: o.count, paidMinor: o.paidMinor, feeMinor: o.feeMinor, netMinor: o.netMinor, unknownCount: Math.max(o.paidUnknownCount, o.feeUnknownCount) };
      view.theirsDeltaMinor = next.balanceMinor - prev.balanceMinor;
      view.merchantWithdrawnMinor = o.merchantWithdrawnMinor;
      const j = judgeBalanceWindow(prev, next, o);
      if (j.outcome !== 'unresolvable') { view.diffMinor = j.diffMinor; view.toleranceMinor = j.toleranceMinor; }
    }
    out.set(d, view);
  }
  return out;
}

export async function fiatReconRunsView(
  tenantId: string, q: { dimension: FiatRunDimension; adapter: FiatChannelAdapter; from: string; to: string },
): Promise<FiatRunsView> {
  const { dimension, adapter, from, to } = q;
  const channel = adapter.channel;
  const runDimension = runDimensionOf(dimension, channel);

  const runs = await prisma.reconRun.findMany({
    where: { tenantId, dimension: runDimension, windowDate: { gte: from, lte: to } },
    select: {
      id: true, windowDate: true, trigger: true, finishedAt: true, sourceKind: true,
      consistentCount: true, mismatchCount: true, unresolvableCount: true, pendingCount: true,
      expectedCount: true, scannedCount: true, unresolvableReason: true, error: true,
    },
  });
  const cells = latestRunPerWindowTrigger(runs);
  const [open, breaks] = await Promise.all([
    openExceptionsByWindow(tenantId, dimension, channel, from, to),
    openCircuitBreaks(tenantId, runDimension, from, to),
  ]);
  const balances = dimension === 'D06'
    ? await balanceViews(tenantId, adapter, [...new Set(cells.map((c) => c.latest.windowDate))])
    : null;

  const rows: FiatRunRowView[] = cells.map(({ latest: r, runs: n }) => {
    const circuitOpen = breaks.has(`${r.windowDate}|${r.trigger}`);
    return {
      runId: r.id, windowDate: r.windowDate, trigger: r.trigger, runsInCell: n, finishedAt: r.finishedAt, sourceKind: r.sourceKind,
      consistentCount: r.consistentCount, mismatchCount: r.mismatchCount, unresolvableCount: r.unresolvableCount, pendingCount: r.pendingCount,
      expectedCount: r.expectedCount, scannedCount: r.scannedCount, coveragePercent: fiatRunCoverage(r.expectedCount, r.scannedCount),
      unresolvableReason: r.unresolvableReason, error: r.error,
      circuitOpen, state: fiatRunState(r, circuitOpen),
      openExceptions: open.get(r.windowDate) ?? [],
      ...(balances ? { balance: balances.get(r.windowDate) } : {}),
    };
  });

  let missingContractFee: FiatRunsView['missingContractFee'];
  if (dimension === 'D21') {
    const gap = Object.prototype.hasOwnProperty.call(CONTRACT_FEE_GAPS, channel) ? CONTRACT_FEE_GAPS[channel] : undefined;
    const tenant = gap ? await prisma.tenant.findUnique({ where: { id: tenantId } }) : null;
    missingContractFee = gap && tenant ? { applicable: true, subChannels: gap(tenant) } : { applicable: false, subChannels: [] };
  }

  return { dimension, channel, currency: adapter.currency, from, to, rows, ...(missingContractFee ? { missingContractFee } : {}) };
}
