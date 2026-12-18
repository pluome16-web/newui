import 'server-only';
import type { DepositNetwork } from '@prisma/client';
import { prisma } from './prisma';
import { fromMinorUnits, ACCOUNT_CURRENCY } from './money';
import { cryptoReconNetworkOptions } from './cryptoReconRunsView';
import { isCryptoRunNetwork } from './cryptoReconRunsViewSpec';
import { evidenceReady, fiatRecheckReady, fiatBalanceReconReady, fiatFeeReconReady } from './reconChannelCapability';
import { fiatAdapterOf } from './fiatChannelAdapter';
import { fiatDailySummaryView } from './fiatDailySummary';
import { loadClosePage } from './reconBalanceSheetPage';
import { parseChannelKey } from './reconBalanceSheetSpec';
import { viewCounts } from './reconExceptionList';
import {
  OVERVIEW_DIMENSIONS, overviewDays, overviewRunDimension, splitRunDimension, overviewCellKey,
  latestRunPerCell, openCircuitCells, unresolvableShareOver, sheetOutcomeState, dailySignalState,
  summarizeDay, objectCardVerdict, cardDisplayOf,
  type OverviewDimensionDef, type OverviewRunRow, type OverviewCellState, type DaySummary, type CardDisplay,
} from './reconOverviewSpec';
import { reconRunState } from './reconRunsViewSpec';

/**
 * **对账总览 · 读层**(T18 第①段,战役「对账优化」,PRD §5.1 T1 页)。`server-only`,**只读**。
 *
 * 口径全在纯层 `reconOverviewSpec.ts`;这里只负责取数,且**不另算**:
 * - 逐笔 / 余额类(D01–D06 · D21):`ReconRun` 按 (维度, 窗口) 跨轮次取最新一行({@link latestRunsByWindow});熔断读 `ReconCircuitBreak`;
 * - D22 / D23:调余额调节页的 `loadClosePage`(同一次读、同一个「当前行」);
 * - D07:调法币日汇总的 `fiatDailySummaryView`(T11c 现成读法);
 * - 待办:调差错台的 `viewCounts`;卡单只给链接(资金监控页),这里不算;
 * - 充提按状态三栏:原「对账管理」接口(已删)的三个 groupBy 原样搬来,口径不变。
 *
 * **每个函数都收 `tenantId`**(调用方只从会话取,不信传参),每条查询都带租户条件 —— 读层按租户参数设计,
 * 将来平台对账总览(T23)逐租户复用同一份。
 */

/** 一格。`finishedAt`:逐笔类 = 那一行的完成时刻;调节表 = 算表时刻;D07 = `null`(读时聚合,没有「一轮」)。 */
export interface OverviewCell {
  state: OverviewCellState;
  /** 这一格落过几行(逐笔类 = 跨轮次的行数;调节表 = 重算次数;D07 = 0)。 */
  runs: number;
  finishedAt: Date | null;
  /** 逐笔类的四个数(照 `ReconRun` 原样);其余 `null`。 */
  counts: { consistent: number; mismatch: number; unresolvable: number; pending: number } | null;
  unresolvableOver: boolean;
  /** 给悬停提示的一句话(调节表的结论说明 / D07 当天入账与金额不符笔数);没有 = `null`。 */
  note: string | null;
}

export interface OverviewObject {
  /** 链(网络枚举)/ 法币通道编码 / 调节表通道键。 */
  key: string;
  label: string;
  /** 有能力声明(接入了对账);`false` = 「未接入对账」。 */
  connected: boolean;
  /** 与 `days` 逐项对齐;没有这一天的结论 = `null`(留空)。 */
  cells: (OverviewCell | null)[];
  display: CardDisplay;
  degradedReason: string | null;
  latestWindowDate: string | null;
  latestAt: Date | null;
}

export interface OverviewDimension extends OverviewDimensionDef {
  objects: OverviewObject[];
  /** 日历一行(与 `days` 对齐);不进日历的维度 = `null`。 */
  summary: DaySummary[] | null;
  display: CardDisplay;
  /** 各对象当前结论里最晚的时刻(卡片「最近一轮」);D08 = 最近一批上传时刻。 */
  latestAt: Date | null;
  /** 卡片上的补充说明(D07 区间内金额不符合计 / D08 按批次核对);没有 = `null`。 */
  note: string | null;
}

export interface ReconOverviewBoard {
  from: string;
  to: string;
  days: string[];
  dimensions: OverviewDimension[];
}

const RUN_SELECT = {
  id: true, dimension: true, windowDate: true, trigger: true, finishedAt: true,
  consistentCount: true, mismatchCount: true, unresolvableCount: true, pendingCount: true, error: true,
} as const;

/**
 * **按窗口跨轮次取每格最新一行**(T18 新写;`reconEvidence.latestRun` 一次只取一格)。
 * `dimensionPrefixes` 形如 `['D01', 'D05']`,取 `ReconRun.dimension` 以 `<前缀>:` 开头、窗口日在区间内的全部行,
 * 按 (维度, 窗口) 只留最新一行(纯层 `latestRunPerCell`)。区间由调用方校验(≤ 31 天),不截断。
 */
export async function latestRunsByWindow(
  tenantId: string, dimensionPrefixes: readonly string[], from: string, to: string,
): Promise<Map<string, { latest: OverviewRunRow; runs: number }>> {
  if (dimensionPrefixes.length === 0) return new Map();
  const rows = await prisma.reconRun.findMany({
    where: { tenantId, windowDate: { gte: from, lte: to }, OR: dimensionPrefixes.map((p) => ({ dimension: { startsWith: `${p}:` } })) },
    select: RUN_SELECT,
  });
  return latestRunPerCell(rows);
}

/** 区间内熔断中的格子(`overviewCellKey` 集合),判法见纯层 `openCircuitCells`。 */
async function openCircuitCellsOf(tenantId: string, dimensionPrefixes: readonly string[], from: string, to: string): Promise<Set<string>> {
  if (dimensionPrefixes.length === 0) return new Set();
  const rows = await prisma.reconCircuitBreak.findMany({
    where: { tenantId, windowDate: { gte: from, lte: to }, OR: dimensionPrefixes.map((p) => ({ dimension: { startsWith: `${p}:` } })) },
    select: { id: true, dimension: true, windowDate: true, trigger: true, status: true, createdAt: true },
  });
  return openCircuitCells(rows);
}

/** 这个维度下,这个对象有没有能力声明(没有 = 「未接入对账」,PRD §2.7 约束 2)。 */
function connectedOf(dimension: string, key: string): boolean {
  switch (dimension) {
    case 'D01': case 'D02': case 'D03': case 'D04':
      return isCryptoRunNetwork(key) && evidenceReady(key as DepositNetwork);
    case 'D05': return fiatRecheckReady(key);
    case 'D06': return fiatBalanceReconReady(key);
    case 'D21': return fiatFeeReconReady(key);
    case 'D07': return fiatAdapterOf(key) !== null;
    default: return true;
  }
}

function objectOf(
  dim: OverviewDimensionDef, key: string, label: string, connected: boolean, cells: (OverviewCell | null)[], days: string[],
): OverviewObject {
  const desc = days.map((d, i) => ({ d, c: cells[i] })).filter((x): x is { d: string; c: OverviewCell } => x.c !== null).reverse();
  let v: { display: CardDisplay; degradedReason: string | null; latestWindowDate: string | null };
  if (dim.source === 'daily') {
    // D07 是信号不是结论:区间内哪天有金额不符,这个对象就是「不一致」;没有就是「无金额不符」(不说一致)。
    // 日期写最近一个有金额不符的那天(写「今天」的话,旁边的红标会被读成今天有金额不符)。
    const lastMismatch = desc.find((x) => x.c.state === 'mismatch');
    v = !connected
      ? { display: 'not_connected', degradedReason: null, latestWindowDate: null }
      : { display: lastMismatch ? 'mismatch' : 'info', degradedReason: null, latestWindowDate: lastMismatch?.d ?? null };
  } else {
    v = objectCardVerdict(connected, desc.map((x) => ({ windowDate: x.d, state: x.c.state, unresolvableOver: x.c.unresolvableOver })));
  }
  const latestAt = desc[0]?.c.finishedAt ?? null;
  return { key, label, connected, cells, ...v, latestAt };
}

function dimensionOf(dim: OverviewDimensionDef, objects: OverviewObject[], days: string[], note: string | null, latestAt?: Date | null): OverviewDimension {
  const summary = dim.inCalendar
    ? days.map((_, i) => summarizeDay(objects.map((o) => ({ connected: o.connected, state: o.cells[i]?.state ?? null }))))
    : null;
  const at = latestAt !== undefined ? latestAt : objects.reduce<Date | null>((m, o) => (o.latestAt && (!m || o.latestAt > m) ? o.latestAt : m), null);
  return { ...dim, objects, summary, display: dim.source === 'batch' ? 'batch' : cardDisplayOf(objects), latestAt: at, note };
}

/**
 * 日历 + 维度卡片(一次取齐,两块读同一份格子)。`range` 由调用方经 `resolveOverviewRange` 校验。
 * 调 `loadClosePage` 时恒给起止两头,它的「没给日期就按最新一张表补」那一支走不到(最后一个参数只为补齐签名)。
 */
export async function reconOverviewBoard(tenantId: string, range: { from: string; to: string }): Promise<ReconOverviewBoard> {
  const { from, to } = range;
  const days = overviewDays(from, to);
  const runDims = OVERVIEW_DIMENSIONS.filter((d) => d.source === 'run');
  const prefixes = runDims.map((d) => d.dimension);

  const [networks, fiatOrderChannels, runs, circuit, close, batchLatest, batchCount] = await Promise.all([
    cryptoReconNetworkOptions(tenantId),
    prisma.depositOrder.groupBy({ by: ['channel'], where: { tenantId, method: 'FIAT' } }),
    latestRunsByWindow(tenantId, prefixes, from, to),
    openCircuitCellsOf(tenantId, prefixes, from, to),
    loadClosePage(tenantId, { from, to, channelKey: null, outcome: null }, new Set<string>(), to),
    prisma.settlementBatch.findFirst({ where: { tenantId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { createdAt: true } }),
    prisma.settlementBatch.count({ where: { tenantId } }),
  ]);

  // 法币通道 = 本租户下过法币单的通道 ∪ 区间内有法币结论的通道(停用了的通道,历史结论照样要看得到)。
  const fiatChannels = new Set(fiatOrderChannels.map((g) => g.channel).filter((c) => !!c));
  for (const { latest } of runs.values()) {
    const s = splitRunDimension(latest.dimension);
    if (s && runDims.some((d) => d.family === 'fiat' && d.dimension === s.dimension)) fiatChannels.add(s.object);
  }
  const fiatList = [...fiatChannels].sort();

  const runCell = (runDimension: string, day: string): OverviewCell | null => {
    const k = overviewCellKey(runDimension, day);
    const hit = runs.get(k);
    if (!hit) return null;
    const r = hit.latest;
    return {
      state: reconRunState(r, circuit.has(k)), runs: hit.runs, finishedAt: r.finishedAt,
      counts: { consistent: r.consistentCount, mismatch: r.mismatchCount, unresolvable: r.unresolvableCount, pending: r.pendingCount },
      unresolvableOver: unresolvableShareOver(r), note: r.error ? `整轮异常:${r.error}` : null,
    };
  };

  // D07:只对接入了对账的法币通道读日汇总(没有适配器的通道读不了,显示「未接入对账」)。
  const daily = new Map<string, Map<string, { count: number; mismatchCount: number }>>();
  for (const ch of fiatList) {
    const adapter = fiatAdapterOf(ch);
    if (!adapter) continue;
    const v = await fiatDailySummaryView(tenantId, { adapter, from, to });
    daily.set(ch, new Map(v.rows.map((r) => [r.day, { count: r.count, mismatchCount: r.mismatchCount }])));
  }

  const sheetByCell = new Map(close.rows.map((r) => [`${r.channelKey}|${r.windowDate}`, r]));

  const out: OverviewDimension[] = [];
  for (const dim of OVERVIEW_DIMENSIONS) {
    if (dim.source === 'run') {
      const objs = dim.family === 'crypto'
        ? networks.map((n) => ({ key: n.network as string, label: n.enabled ? n.label : `${n.label}(已停用)` }))
        : fiatList.map((c) => ({ key: c, label: c }));
      const objects = objs.map((o) => {
        const rd = overviewRunDimension(dim.dimension, o.key);
        return objectOf(dim, o.key, o.label, connectedOf(dim.dimension, o.key), days.map((d) => runCell(rd, d)), days);
      });
      out.push(dimensionOf(dim, objects, days, null));
    } else if (dim.source === 'sheet') {
      const objects = close.channels
        .filter((c) => (parseChannelKey(c.channelKey)?.family === 'crypto') === (dim.family === 'crypto'))
        .map((c) => objectOf(dim, c.channelKey, c.label, true, days.map((d) => {
          const s = sheetByCell.get(`${c.channelKey}|${d}`);
          return s ? {
            state: sheetOutcomeState(s.outcome), runs: s.versions, finishedAt: new Date(s.computedAt),
            counts: null, unresolvableOver: false, note: s.outcomeDetail,
          } : null;
        }), days));
      out.push(dimensionOf(dim, objects, days, null));
    } else if (dim.source === 'daily') {
      let mismatchTotal = 0;
      const objects = fiatList.map((ch) => {
        const perDay = daily.get(ch);
        return objectOf(dim, ch, ch, connectedOf(dim.dimension, ch), days.map((d) => {
          const x = perDay?.get(d);
          if (!x) return null;
          mismatchTotal += x.mismatchCount;
          return {
            state: dailySignalState(x.mismatchCount), runs: 0, finishedAt: null, counts: null, unresolvableOver: false,
            note: `入账 ${x.count} 笔 · 金额不符 ${x.mismatchCount} 笔`,
          };
        }), days);
      });
      out.push(dimensionOf(dim, objects, days, objects.some((o) => o.connected) ? `区间内金额不符 ${mismatchTotal} 笔` : null));
    } else {
      out.push(dimensionOf(dim, [], days,
        batchCount > 0 ? `按上传批次核对,不按日出结论;共 ${batchCount} 批` : '按上传批次核对,不按日出结论;还没有上传过',
        batchLatest?.createdAt ?? null));
    }
  }
  return { from, to, days, dimensions: out };
}

/** 待办:差错台的四个视图计数,**只调 `viewCounts`**(「待复核」与审批待办数的是同一批单,只取这一份)。 */
export async function reconOverviewTodos(tenantId: string, actorId: string): Promise<{ mine: number; unclaimed: number; pendingReview: number; overdue: number }> {
  const c = await viewCounts(tenantId, actorId);
  return { mine: c.mine, unclaimed: c.unclaimed, pendingReview: c.pendingReview, overdue: c.overdue };
}

export interface StatusKV { key: string; count: number; usd: string }
export interface DepositWithdrawalByStatus { deposits: StatusKV[]; withdrawalsByStatus: StatusKV[]; withdrawalsByPayout: StatusKV[] }

/**
 * 充提按状态三栏(原「对账管理」接口 `funds/route.ts` 的三个 groupBy 原样搬来,PO 2026-09-29 定 C,D-610;旧接口已删)。
 * 口径不变:充值按单据状态 · Σ入账美元;提现按单据态 · Σ金额;加密提现(`network` 非空)按出款态 · Σ金额。
 */
export async function depositWithdrawalByStatus(tenantId: string): Promise<DepositWithdrawalByStatus> {
  const [depByStatus, wdByStatus, wdByPayout] = await Promise.all([
    prisma.depositOrder.groupBy({ by: ['status'], where: { tenantId }, _count: { _all: true }, _sum: { creditedUsdCents: true } }),
    prisma.transaction.groupBy({ by: ['status'], where: { tenantId, type: 'WITHDRAWAL' }, _count: { _all: true }, _sum: { amount: true } }),
    prisma.transaction.groupBy({ by: ['payoutStatus'], where: { tenantId, type: 'WITHDRAWAL', network: { not: null } }, _count: { _all: true }, _sum: { amount: true } }),
  ]);
  const usd = (c: bigint | null | undefined) => fromMinorUnits(c ?? 0n, ACCOUNT_CURRENCY);
  const byKey = <T extends { _count: { _all: number } }>(rows: T[], key: (r: T) => string, sum: (r: T) => bigint | null): StatusKV[] =>
    rows.map((r) => ({ key: key(r), count: r._count._all, usd: usd(sum(r)) }));
  return {
    deposits: byKey(depByStatus, (r) => r.status, (r) => r._sum.creditedUsdCents),
    withdrawalsByStatus: byKey(wdByStatus, (r) => r.status, (r) => r._sum.amount),
    withdrawalsByPayout: byKey(wdByPayout, (r) => r.payoutStatus, (r) => r._sum.amount),
  };
}
