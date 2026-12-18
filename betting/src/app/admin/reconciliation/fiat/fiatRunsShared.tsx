'use client';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { DatePicker, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import dayjs, { type Dayjs } from 'dayjs';
import { AuditTag, FilterBar, STATUS_TAGS, useAdminTime } from '@/components/admin';
import type { AuditTagStyle } from '@/lib/auditTriStateSpec';
import { COL, COL_TEXT } from '@/lib/adminColumnWidths';
import { fromMinorUnits, formatCny, groupAmount } from '@/lib/money';
import { KIND_REGISTRY } from '@/lib/reconExceptionSpec';
import { openExceptionsDeepLink, EXCEPTIONS_PAGE_PATH } from '@/lib/reconExceptionDeepLinkSpec';
import { runTagCheckedCount } from '@/lib/reconRunsViewSpec';
import {
  FIAT_RUN_TRIGGER_LABEL, FIAT_RUNS_MAX_SPAN_DAYS, type FiatRunDimension, type FiatRunState,
} from '@/lib/fiatReconRunsViewSpec';

const { Text } = Typography;

// 法币渠道对账页三个只读页签(逐笔复核 / 余额粗核 / 费率核对,T11b)共用的一半:取数钩子、标签词、公共列。
//
// ── 状态词只有一份(D-550 第 6 条)───────────────────────────────────────────────
// 全部取自全后台登记表 `STATUS_TAGS`,这里只做「这一格用哪个键」:一致 / 不一致沿用对账词表(T31)的
// `RECON_MATCHED` / `RECON_MISMATCH`,核不了沿用资金监控的 `FUEL_UNKNOWN`(核不了不上色);登记表里原来没有的
// 「待判」「已熔断」与余额粗核的两种说法(超容差 / 合并待重判)本单补登在 `RECON_RUN_*`。
// 四个计数列的表头也读这里的词,不另写。

type TagKey = keyof typeof STATUS_TAGS;
const tagOf = (k: TagKey): AuditTagStyle => ({ color: STATUS_TAGS[k].color, text: STATUS_TAGS[k].text });

export const RUN_TAG: Record<FiatRunState, AuditTagStyle> = {
  consistent: tagOf('RECON_MATCHED'),
  mismatch: tagOf('RECON_MISMATCH'),
  unresolvable: tagOf('FUEL_UNKNOWN'),
  pending: tagOf('RECON_RUN_PENDING'),
  circuit_open: tagOf('RECON_RUN_CIRCUIT_OPEN'),
};

export const BALANCE_RUN_TAG: Record<FiatRunState, AuditTagStyle> = {
  ...RUN_TAG,
  mismatch: tagOf('RECON_RUN_BALANCE_OVER'),
  pending: tagOf('RECON_RUN_BALANCE_MERGE_PENDING'),
};

/** 数据源(`ReconRun.sourceKind`)→ 中文。与资金托管页「最近一轮实际数据源」同一组词(第三方 / 同源)。 */
export const SOURCE_KIND_TEXT: Record<string, string> = {
  THIRD_PARTY: '第三方', SAME_SOURCE: '同源', CHANNEL_API: '通道接口', FILE: '文件',
};

// ── 接口响应形状(`jsonOk` 序列化后:BigInt → 字符串,Date → ISO 串)────────────────────────
export interface OpenExceptionCount { dimension: string; kind: string; count: number }
export interface SnapView { snapshotDate: string; takenAt: string; balanceMinor: string }
export interface BalanceView {
  prev: SnapView | null; next: SnapView | null;
  ours: { count: number; paidMinor: string; feeMinor: string; netMinor: string; unknownCount: number } | null;
  theirsDeltaMinor: string | null; diffMinor: string | null; toleranceMinor: string | null;
  /** 窗口内此刻已生效的商户出金登记合计(T10e);两端快照不全 = `null`。 */
  merchantWithdrawnMinor: string | null;
}
export interface RunRow {
  runId: string; windowDate: string; trigger: string; runsInCell: number; finishedAt: string; sourceKind: string | null;
  consistentCount: number; mismatchCount: number; unresolvableCount: number; pendingCount: number;
  expectedCount: number | null; scannedCount: number | null; coveragePercent: number | null;
  unresolvableReason: string | null; error: string | null; circuitOpen: boolean; state: FiatRunState;
  openExceptions: OpenExceptionCount[];
  balance?: BalanceView;
}
export interface RunsData {
  dimension: FiatRunDimension; channel: string; currency: string; from: string; to: string; rows: RunRow[];
  missingContractFee?: { applicable: boolean; subChannels: { code: string; name: string }[] };
}

export type RunsState =
  | { kind: 'loading' }
  | { kind: 'error'; reason: string }
  | { kind: 'ready'; data: RunsData };

/** 取数:起止不给 = 接口默认最近 30 天;改了区间就带上。 */
export function useFiatRuns(dimension: FiatRunDimension, channel: string) {
  const [range, setRange] = useState<[string, string] | null>(null);
  const [state, setState] = useState<RunsState>({ kind: 'loading' });
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = new URLSearchParams({ dimension, channel });
      if (range) { q.set('from', range[0]); q.set('to', range[1]); }
      const res = await fetch(`/api/admin/reconciliation/fiat/runs?${q.toString()}`);
      const json = await res.json().catch(() => null) as { ok: boolean; data?: RunsData; error?: string } | null;
      if (json?.ok && json.data) setState({ kind: 'ready', data: json.data });
      else setState({ kind: 'error', reason: json?.error ?? `加载失败(${res.status})` });
    } catch {
      setState({ kind: 'error', reason: '网络错误,请重试' });
    } finally {
      setLoading(false);
    }
  }, [dimension, channel, range]);
  useEffect(() => { void load(); }, [load]);
  return { state, loading, reload: load, setRange };
}

/** 法币页签的窗口日说明:按通道日切(区间条上那一句,四个法币页签共用)。 */
export const FIAT_DAY_CUT_NOTE = '窗口日按通道日切(SGPay 为 UTC+8)';

/**
 * 窗口日区间选择。显示接口实际用的起止(默认最近 30 天),超过上限由接口拒绝并提示。
 * 日汇总页签(T11c)也用这一个,只换上限(`maxSpanDays`,31 天)。
 * `dayCutNote`:窗口日怎么切的那一句,由页面传入(T9a:法币按通道日切、加密按租户日界,不再写死 SGPay)。
 */
/** 日期段一行;`onRefresh` 给了就在这一行最右端放刷新钮,下面那张表不再单独占一行放它(2026-09-30,见 `RefreshButton`)。 */
export function RangeBar({ data, onChange, extra, dayCutNote, maxSpanDays = FIAT_RUNS_MAX_SPAN_DAYS, onRefresh, refreshing }: {
  data: { from: string; to: string } | null; onChange: (r: [string, string]) => void; extra?: ReactNode; dayCutNote: string; maxSpanDays?: number;
  onRefresh?: () => unknown; refreshing?: boolean;
}) {
  const value: [Dayjs, Dayjs] | null = data ? [dayjs(data.from), dayjs(data.to)] : null;
  return (
    <FilterBar onRefresh={onRefresh} refreshing={refreshing}>
      <DatePicker.RangePicker
        value={value} allowClear={false}
        onChange={(v) => { if (v && v[0] && v[1]) onChange([v[0].format('YYYY-MM-DD'), v[1].format('YYYY-MM-DD')]); }}
      />
      <Text type="secondary" style={{ fontSize: 12 }}>{dayCutNote}· 一次最多 {maxSpanDays} 天</Text>
      {extra}
    </FilterBar>
  );
}

/** 最小单位金额 → 页面写法(CNY 走 `formatCny`,其余「千分位 + 币种」)。取不到 = 「—」。 */
export function minorText(v: string | null | undefined, currency: string): string {
  if (v === null || v === undefined) return '—';
  const s = fromMinorUnits(BigInt(v), currency);
  return currency === 'CNY' ? formatCny(s) : `${groupAmount(s) ?? s} ${currency}`;
}

export const mono = (v: ReactNode) => <span style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontVariantNumeric: 'tabular-nums' }}>{v}</span>;

const kindLabel = (kind: string) => (KIND_REGISTRY as Record<string, { label: string }>)[kind]?.label ?? kind;

/**
 * 这一窗口的未关闭差错单:「N 张 · 去差错台」,深链规则见 `openExceptionsDeepLink`(法币 / 加密同一份)。
 * 悬停看按维度 / 细类的分项;`note`(可选)追加在悬停末尾 —— 加密页用它说明「差错台不区分链」。
 */
export function openExceptionsCell(windowDate: string, items: OpenExceptionCount[], fallbackDimension: string, note?: string): ReactNode {
  const total = items.reduce((n, x) => n + x.count, 0);
  const href = openExceptionsDeepLink(windowDate, items, fallbackDimension);
  const breakdown = items.map((x) => `${x.dimension} · ${kindLabel(x.kind)} ${x.count} 张`).join(';');
  const base = total > 0 ? breakdown : '这一窗口没有未关闭的差错单(已关闭的在差错台「全部」视图里)';
  return (
    <Tooltip title={note ? `${base}。${note}` : base}>
      <a href={href}>{total > 0 ? `${total} 张 · 去差错台` : '0 · 去差错台'}</a>
    </Tooltip>
  );
}

/** 说明列:熔断中 → 链到差错台顶部熔断横幅;否则原样给核不了原因 / 整轮错误。 */
function reasonCell(r: RunRow): ReactNode {
  if (r.circuitOpen) return <a href={EXCEPTIONS_PAGE_PATH}>已熔断,待放行 / 重跑 →</a>;
  return reasonText(r.error ? `整轮异常:${r.error}` : r.unresolvableReason);
}

/**
 * 说明列的一格:单行截断 + 悬停看全。**列上要配 `ellipsis`**(见 {@link REASON_ELLIPSIS}):antd 只有在有列声明 `ellipsis` 时
 * 才把表格排成 `table-layout: fixed`;否则按内容自动分宽 —— 实测费率页签一条长原因把「说明」撑到 401、其余列被压窄,
 * colgroup 写的宽度全不作数。说明列配 `ellipsis: REASON_ELLIPSIS`。
 */
export function reasonText(text: string | null): ReactNode {
  if (!text) return <Text type="secondary">—</Text>;
  return <Tooltip title={text}><span style={{ fontSize: 12 }}>{text}</span></Tooltip>;
}

/**
 * 说明列的截断设置(单行截断,悬停由 {@link reasonText} 的 Tooltip 给全文);三张表的说明列都要写
 * `width: COL_TEXT, ellipsis: REASON_ELLIPSIS`。列对象不写成展开式,因为列宽守卫(`test/adminTableScrollX.test.ts`)按字面读每列的 `width`。
 */
export const REASON_ELLIPSIS = { showTitle: false } as const;

/**
 * 逐笔复核与费率核对两张表的列(两边的行都是「窗口日 × 轮次」的一条 `ReconRun`)。每列写宽度、取自档位。
 * `tag` 结论列经三态原语 `AuditTag`:应核为 0 **且一致**时显示「无对象」而不是绿色「一致」;应核 0 · 核不了照「核不了」显示
 * (对象数统一走 `runTagCheckedCount`,与加密页同一份,T9b / D-573)。
 */
export function recheckColumns(opts: { exceptionsDimension: string; exceptionsHeader: string }): ColumnsType<RunRow> {
  return [
    { title: '窗口日', dataIndex: 'windowDate', width: COL.tag, render: (v: string) => mono(v) },
    { title: '轮次', dataIndex: 'trigger', width: COL.num, render: (v: string) => FIAT_RUN_TRIGGER_LABEL[v] ?? v },
    {
      title: '结论', key: 'state', width: COL.tag,
      render: (_: unknown, r) => <AuditTag level={r.state} accountsChecked={runTagCheckedCount(r)} mapping={RUN_TAG} />,
    },
    { title: RUN_TAG.consistent.text, dataIndex: 'consistentCount', width: COL.num, align: 'right' as const, render: (v: number) => mono(v) },
    { title: RUN_TAG.mismatch.text, dataIndex: 'mismatchCount', width: COL.num, align: 'right' as const, render: (v: number) => mono(v) },
    { title: RUN_TAG.unresolvable.text, dataIndex: 'unresolvableCount', width: COL.num, align: 'right' as const, render: (v: number) => mono(v) },
    { title: RUN_TAG.pending.text, dataIndex: 'pendingCount', width: COL.num, align: 'right' as const, render: (v: number) => mono(v) },
    {
      // 格里只放百分比,「实核 / 应核」进悬停:第一版写成「101/101 · 100%」给 `COL.tag`,1350 屏实测折成两行(行高 67 vs 49)。
      title: '覆盖率', key: 'coverage', width: COL.num, align: 'right' as const,
      render: (_: unknown, r) => r.coveragePercent === null
        ? <Text type="secondary">—</Text>
        : <Tooltip title={`实核 ${r.scannedCount} / 应核 ${r.expectedCount}`}>{mono(`${r.coveragePercent}%`)}</Tooltip>,
    },
    { title: '数据源', dataIndex: 'sourceKind', width: COL.num, render: (v: string | null) => (v ? SOURCE_KIND_TEXT[v] ?? v : <Text type="secondary">—</Text>) },
    { title: '说明', key: 'reason', width: COL_TEXT, ellipsis: REASON_ELLIPSIS, render: (_: unknown, r) => reasonCell(r) },
    {
      // 「12 张 · 去差错台」实测约 93px + 单元格内边距 32:`COL.tag`(120)放两位数正好卡边,给 `shortId`(160)留出三位数的余量。
      title: opts.exceptionsHeader, key: 'open', width: COL.shortId,
      render: (_: unknown, r) => openExceptionsCell(r.windowDate, r.openExceptions, opts.exceptionsDimension),
    },
    { title: '结论时刻', dataIndex: 'finishedAt', width: COL.datetime, render: (v: string) => <TimeCell v={v} /> },
  ];
}

export function TimeCell({ v }: { v: string | null | undefined }) {
  const T = useAdminTime();
  return <>{T.cell(v ?? null)}</>;
}
