'use client';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Alert, Button, Card, Select, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { AdminEmpty, AdminTable, AuditTag, STATUS_TAGS } from '@/components/admin';
import type { AuditTagStyle } from '@/lib/auditTriStateSpec';
import { COL, COL_TEXT, sumColumnWidths } from '@/lib/adminColumnWidths';
import { EXCEPTIONS_PAGE_PATH } from '@/lib/reconExceptionDeepLinkSpec';
import { RUN_TRIGGER_LABEL, runTagCheckedCount, type ReconRunState } from '@/lib/reconRunsViewSpec';
import {
  D04_COUNT_HINTS, D04_COUNT_LABELS, scanRangeText, scanRangeTone, scanRangeHint, scanRangeHeaderHint,
  type CountLabels, type CryptoRunDimension, type CryptoNetworkOption, type ScanRange,
} from '@/lib/cryptoReconRunsViewSpec';
import { D04ItemsPanel } from './D04ItemsPanel';
import {
  RUN_TAG, SOURCE_KIND_TEXT, REASON_ELLIPSIS, RangeBar, TimeCell, mono, openExceptionsCell, reasonText,
  type OpenExceptionCount,
} from '../fiat/fiatRunsShared';

const { Text } = Typography;

// 「加密渠道对账」页四个页签共用的一张结论表(T9a,战役「对账优化」,D-569)。**只读**:D01–D04 每一轮落进
// `ReconRun` 的四个数 + 覆盖率 + 数据源 + 核不了原因,按「窗口日 × 轮次」一行,同一格跑过多轮只显示最新那一轮。
// 非「一致」一律不显示绿(PRD §3.9);应核为 0 显示「无对象」(三态原语 AuditTag);熔断中的行链到差错台处理熔断。
// 列与单元格复用法币页签那一份(`fiatRunsShared.tsx`:标签词 · 说明列截断 · 差错单格 · 时刻格),状态词只取登记表。

/** 差错台不能按链筛(差错单的维度是纯 `D01`,链只在去重键里)—— 「去差错台」旁边写明(D-569 第 8 条)。 */
export const EXCEPTIONS_CHAIN_NOTE = '差错台不区分链,会看到这一天所有链的该类单子';

type TagKey = keyof typeof STATUS_TAGS;
const tagOf = (k: TagKey): AuditTagStyle => ({ color: STATUS_TAGS[k].color, text: STATUS_TAGS[k].text });

/** 地址余额与冻结(D04)同一个结论在那张表里的说法:不一致 = 有冻结 · 待判 = 覆盖存疑。 */
const SCREEN_RUN_TAG: Record<ReconRunState, AuditTagStyle> = {
  ...RUN_TAG,
  mismatch: tagOf('RECON_RUN_FROZEN'),
  pending: tagOf('RECON_RUN_COVERAGE_DOUBT'),
};

// ── 接口响应形状(`jsonOk` 序列化后:Date → ISO 串)──────────────────────────────────────
export interface CryptoRunRow {
  runId: string; windowDate: string; trigger: string; runsInCell: number; finishedAt: string; sourceKind: string | null;
  consistentCount: number; mismatchCount: number; unresolvableCount: number; pendingCount: number;
  expectedCount: number | null; scannedCount: number | null; coveragePercent: number | null;
  unresolvableReason: string | null; error: string | null; circuitOpen: boolean; state: ReconRunState;
  openExceptions: OpenExceptionCount[]; scanRange: ScanRange;
}
interface CryptoRunsData {
  dimension: CryptoRunDimension; network: string; networkLabel: string; from: string; to: string; tzOffsetMin: number;
  countLabels: CountLabels | null; rows: CryptoRunRow[];
}
type RunsState = { kind: 'loading' } | { kind: 'error'; reason: string } | { kind: 'ready'; data: CryptoRunsData };

function useCryptoRuns(dimension: CryptoRunDimension, network: string) {
  const [range, setRange] = useState<[string, string] | null>(null);
  const [state, setState] = useState<RunsState>({ kind: 'loading' });
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = new URLSearchParams({ dimension, network });
      if (range) { q.set('from', range[0]); q.set('to', range[1]); }
      const res = await fetch(`/api/admin/reconciliation/crypto/runs?${q.toString()}`);
      const json = await res.json().catch(() => null) as { ok: boolean; data?: CryptoRunsData; error?: string } | null;
      if (json?.ok && json.data) setState({ kind: 'ready', data: json.data });
      else setState({ kind: 'error', reason: json?.error ?? `加载失败(${res.status})` });
    } catch {
      setState({ kind: 'error', reason: '网络错误,请重试' });
    } finally {
      setLoading(false);
    }
  }, [dimension, network, range]);
  useEffect(() => { void load(); }, [load]);
  return { state, loading, reload: load, setRange };
}

/** 租户日界说明:分钟偏移 → 「UTC+8」。 */
function tzText(min: number): string {
  const sign = min < 0 ? '-' : '+';
  const a = Math.abs(min);
  const h = Math.floor(a / 60);
  const m = a % 60;
  return `UTC${sign}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
}

/**
 * 计数列表头:D04 按自己的含义写(纯层 `D04_COUNT_LABELS`,接口回的 `countLabels` 是同一个对象;悬停看这一格数的是什么);
 * D01–D03 沿用登记表的通用四词(与法币页签同一组)。
 */
function countTitle(dimension: CryptoRunDimension, k: keyof CountLabels): ReactNode {
  if (dimension !== 'D04') return RUN_TAG[k].text;
  return <Tooltip title={D04_COUNT_HINTS[k]}><span style={{ borderBottom: '1px dotted currentColor', cursor: 'help' }}>{D04_COUNT_LABELS[k]}</span></Tooltip>;
}

/** 说明列:熔断中 → 「去差错台处理熔断」(横幅在差错台顶部);否则原样给核不了原因 / 整轮错误。 */
function cryptoReasonCell(r: CryptoRunRow): ReactNode {
  if (r.circuitOpen) return <a href={EXCEPTIONS_PAGE_PATH}>已熔断 · 去差错台处理熔断 →</a>;
  return reasonText(r.error ? `整轮异常:${r.error}` : r.unresolvableReason);
}

/**
 * 取数范围格(T9b):文案、色调、悬停明细全部来自纯层(`cryptoReconRunsViewSpec`),这里只挑 antd 的字色。
 * **没有绿色**:截掉 > 0 用警示色,记录了没截掉用普通字,未记录 / 无法解读 / 无取数行用灰字。
 */
function scanRangeCell(r: ScanRange): ReactNode {
  const tone = scanRangeTone(r);
  const text = scanRangeText(r);
  // 不走等宽字:实测 1350 屏「选址 200 / 计划 1,340(截掉 1,140)」等宽字 242px,超出 240 档的内容区(224);正文字体 178px,
  // 五位数的最坏情形(选址 20,000 / 计划 99,999(截掉 79,999))221px 仍放得下、不折行。
  const body = tone === 'warn' ? <Text type="warning">{text}</Text> : tone === 'muted' ? <Text type="secondary">{text}</Text> : text;
  return (
    <Tooltip title={<div>{scanRangeHint(r).map((l) => <div key={l}>{l}</div>)}</div>}>
      <span data-scan-range={r.kind} data-scan-tone={tone} style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{body}</span>
    </Tooltip>
  );
}

/**
 * 结论表的列(每列写宽度、取自档位;说明列配 `ellipsis`,否则 antd 不走固定布局、列宽不作数)。
 * 列对象逐个写字面量(列宽守卫按字面读 `width`,不许展开式)。
 */
export function cryptoRunColumns(dimension: CryptoRunDimension): ColumnsType<CryptoRunRow> {
  const mapping = dimension === 'D04' ? SCREEN_RUN_TAG : RUN_TAG;
  return [
    { title: '窗口日', dataIndex: 'windowDate', width: COL.tag, render: (v: string) => mono(v) },
    { title: '轮次', dataIndex: 'trigger', width: COL.num, render: (v: string) => RUN_TRIGGER_LABEL[v] ?? v },
    {
      // 「无对象」只改写**一致**:三态原语见应核 0 就写「无对象」,而 D01–D03「取数层没结论」那一轮正是应核 0 · 核不了 1
      // (实机看到过:核不了被显示成灰色「无对象」)—— 对象数走 `runTagCheckedCount`(与法币页同一份,T9b / D-573)。
      title: '结论', key: 'state', width: COL.tag,
      render: (_: unknown, r) => <AuditTag level={r.state} accountsChecked={runTagCheckedCount(r)} mapping={mapping} />,
    },
    { title: countTitle(dimension, 'consistent'), dataIndex: 'consistentCount', width: COL.num, align: 'right' as const, render: (v: number) => mono(v) },
    { title: countTitle(dimension, 'mismatch'), dataIndex: 'mismatchCount', width: COL.num, align: 'right' as const, render: (v: number) => mono(v) },
    { title: countTitle(dimension, 'unresolvable'), dataIndex: 'unresolvableCount', width: COL.num, align: 'right' as const, render: (v: number) => mono(v) },
    { title: countTitle(dimension, 'pending'), dataIndex: 'pendingCount', width: COL.num, align: 'right' as const, render: (v: number) => mono(v) },
    {
      title: '覆盖率', key: 'coverage', width: COL.num, align: 'right' as const,
      render: (_: unknown, r) => r.coveragePercent === null
        ? <Text type="secondary">—</Text>
        : <Tooltip title={`实核 ${r.scannedCount} / 应核 ${r.expectedCount}`}>{mono(`${r.coveragePercent}%`)}</Tooltip>,
    },
    {
      title: <Tooltip title={scanRangeHeaderHint(dimension)}><span style={{ borderBottom: '1px dotted currentColor', cursor: 'help' }}>取数范围</span></Tooltip>,
      key: 'scanRange', width: COL.tag2, render: (_: unknown, r) => scanRangeCell(r.scanRange),
    },
    { title: '数据源', dataIndex: 'sourceKind', width: COL.num, render: (v: string | null) => (v ? SOURCE_KIND_TEXT[v] ?? v : <Text type="secondary">—</Text>) },
    { title: '说明', key: 'reason', width: COL_TEXT, ellipsis: REASON_ELLIPSIS, render: (_: unknown, r) => cryptoReasonCell(r) },
    {
      title: <Tooltip title={`本链的未关闭差错单。${EXCEPTIONS_CHAIN_NOTE}`}><span style={{ borderBottom: '1px dotted currentColor', cursor: 'help' }}>未关闭差错单</span></Tooltip>,
      key: 'open', width: COL.shortId,
      render: (_: unknown, r) => openExceptionsCell(r.windowDate, r.openExceptions, dimension, EXCEPTIONS_CHAIN_NOTE),
    },
    { title: '结论时刻', dataIndex: 'finishedAt', width: COL.datetime, render: (v: string) => <TimeCell v={v} /> },
  ];
}

const RUNS_EMPTY_TEXT = '这条链这段时间还没有这一项的结论 —— 窗口日过完、取数层取全之后的第一轮定时核对才会出现在这里';

const TAB_FOOTNOTE: Record<CryptoRunDimension, string> = {
  D01: '应核 = 这条链这一天取数层看到的每一笔转入(按充值地址 / 国库认领),加上我方这一天的加密充值单与已入账单的账本闭合(D20),各算一笔。',
  D02: '应核 = 这条链这一天的出款(已发出 / 已确认的提现逐笔对链上转出),加上已确认提现的冻结凭证闭合(D20)与国库的每一笔转出。打款存疑的提现计「核不了」,走专门流程。',
  D03: '应核 = 这条链这一天从充值地址转出的每一笔(应有对应的归集记录)。',
  D04: '应核 = 真收到过钱的充值地址与国库地址 × 代币,逐个读链上余额并查是否被发行方冻结;四个数的含义与另外三个页签不同,悬停表头看每一格数的是什么。',
};

export function CryptoRunsTab({ dimension, networks }: { dimension: CryptoRunDimension; networks: CryptoNetworkOption[] }) {
  const [network, setNetwork] = useState<string>((networks.find((n) => n.enabled) ?? networks[0])?.network ?? '');
  if (!network) return <Card><AdminEmpty text="本租户还没有启用加密收款链,也没有历史的加密对账结论" /></Card>;
  return <CryptoRunsBody key={network} dimension={dimension} networks={networks} network={network} onNetwork={setNetwork} />;
}

function NetworkPicker({ networks, value, onChange }: { networks: CryptoNetworkOption[]; value: string; onChange: (n: string) => void }) {
  return (
    <Select value={value} onChange={onChange} style={{ width: 240 }} aria-label="选择链"
      options={networks.map((n) => ({ value: n.network, label: n.enabled ? n.label : `${n.label}(已停用 · 历史结论)` }))} />
  );
}

function CryptoRunsBody({ dimension, networks, network, onNetwork }: {
  dimension: CryptoRunDimension; networks: CryptoNetworkOption[]; network: string; onNetwork: (n: string) => void;
}) {
  const { state, loading, reload, setRange } = useCryptoRuns(dimension, network);
  const data = state.kind === 'ready' ? state.data : null;
  const columns = cryptoRunColumns(dimension);
  const label = networks.find((n) => n.network === network)?.label ?? network;
  return (
    <Card title={`${label} · 最新一轮结论(每日定时 / T+1 / T+7 复核)`}>
      <RangeBar data={data} onChange={setRange} onRefresh={reload} refreshing={loading}
        dayCutNote={data ? `窗口日按租户日界(${tzText(data.tzOffsetMin)})` : '窗口日按租户日界'}
        extra={<NetworkPicker networks={networks} value={network} onChange={onNetwork} />} />
      {state.kind === 'error' && (
        <Alert type="error" showIcon style={{ marginBottom: 12 }} message="加载失败" description={state.reason}
          action={<Button size="small" onClick={() => void reload()}>重试</Button>} />
      )}
      {/* 地址余额与冻结页签:行可展开,列出这一天的覆盖存疑与此刻被冻结的地址 × 代币(T9b)。两张表分开写(而不是 expandable 三元),
          展开列占的 48px 才能按字面计进 scroll.x —— 列宽守卫按字面读 columnWidth 与 sumColumnWidths 的第二个参数。 */}
      {dimension === 'D04' ? (
        <AdminTable<CryptoRunRow> ghost rowKey="runId" loading={loading} dataSource={data?.rows ?? []} columns={columns}
          pagination={{ pageSize: 20, hideOnSinglePage: true, showSizeChanger: false }}
          expandable={{ columnWidth: COL.select, expandedRowRender: (r) => <D04ItemsPanel network={network} windowDate={r.windowDate} /> }}
          locale={{ emptyText: <AdminEmpty text={RUNS_EMPTY_TEXT} /> }}
          scroll={{ x: sumColumnWidths(columns, COL.select) }} />
      ) : (
        <AdminTable<CryptoRunRow> ghost rowKey="runId" loading={loading} dataSource={data?.rows ?? []} columns={columns}
          pagination={{ pageSize: 20, hideOnSinglePage: true, showSizeChanger: false }}
          locale={{ emptyText: <AdminEmpty text={RUNS_EMPTY_TEXT} /> }}
          scroll={{ x: sumColumnWidths(columns) }} />
      )}
      <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 8 }}>
        一行 = 这条链一个窗口日的一轮核对(同一格跑过多轮只显示最新那一轮)。{TAB_FOOTNOTE[dimension]}
        「核不了」不是「没问题」,是这一轮没法回答(取数层没取全 / 查询失败 / 预算用完 / 熔断),下一轮会接着查。
        「未关闭差错单」只数这条链的;点「去差错台」:{EXCEPTIONS_CHAIN_NOTE}。
        「取数范围」= 同一天同一轮次链上取数扫了多少地址;「未记录」是本功能上线前的轮次或那一轮没走到选址,不代表没截断。
        {dimension === 'D04' && '点行首「+」展开:这一天覆盖存疑的地址 × 代币,与本链此刻被冻结的地址 × 代币。'}
      </Text>
    </Card>
  );
}
