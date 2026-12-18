'use client';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Alert, Button, Card, Col, Row, Space, Tag, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  AdminEmpty, AdminPageHeader, AdminBlockErrorBoundary, AdminTable, SnapshotAt, STATUS_TAGS,
  depositStatusKey, fmtUsd, payoutStatusKey, useAdminTime,
} from '@/components/admin';
import { formatUsd } from '@/lib/money';
import { COL, COL_NAME, COL_TEXT, sumColumnWidths } from '@/lib/adminColumnWidths';
import { RECON_WINDOW_PERIOD_MS } from '@/lib/reconciliationPeriods';
import { EXCEPTIONS_PAGE_PATH } from '@/lib/reconExceptionDeepLinkSpec';
import {
  dayCellDisplay, overviewTagKey,
  type CardDisplay, type DayCellDisplay, type DaySummary, type OverviewCellState, type OverviewSource,
} from '@/lib/reconOverviewSpec';
import {
  durationText,
  type AmountAgg, type AutoMatchRate, type HandlingTime, type Severity, type TrendDay, type UnrecoverableRow,
} from '@/lib/reconOverviewMetricsSpec';
import {
  SOURCE_TAG, keyStatusText, quotaText,
  type SourceDisplay, type SourceKeyStatus, type SourceKind, type SourceQuota,
} from '@/lib/reconSourceListSpec';

const { Text } = Typography;

// 「对账总览」(T18 第①段,战役「对账优化」,PRD §5.1 T1 页):运营一进「对账」先看到今天要做什么、哪些维度不对、
// 哪天漏跑、钱差多少、数据源健不健康,再点进各页处理。**只汇总、不判定、不处置** —— 每个数都来自各对账页已有的读层
// (口径在 `reconOverviewSpec.ts` / `reconOverviewMetricsSpec.ts` / `reconSourceListSpec.ts`),并链到出处页。
// 金额指标与数据源块是第②段(PO 定 D-614:未核平金额取绝对值合计、金额未知单列;自动匹配率按笔数、页面标明)。
// 旧「对账管理」页的「充提按状态」三栏(D-610)原样搬到本页底部;旧接口 `funds` 已删,数据改由总览接口一起下发。
// 原来那三条「已搬到 X 页」的跳转提示删掉了 —— 资金安全 / 资金监控 / 法币渠道对账都在菜单里。

type TagKey = keyof typeof STATUS_TAGS;
const tagOf = (k: string | null): { color: string; text: string } | null =>
  k && k in STATUS_TAGS ? STATUS_TAGS[k as TagKey] : null;

// ── 接口响应形状(`jsonOk` 序列化后:Date → ISO 串)────────────────────────────────────
interface Cell {
  state: OverviewCellState; runs: number; finishedAt: string | null;
  counts: { consistent: number; mismatch: number; unresolvable: number; pending: number } | null;
  unresolvableOver: boolean; note: string | null;
}
interface Obj {
  key: string; label: string; connected: boolean; cells: (Cell | null)[];
  display: CardDisplay; degradedReason: string | null; latestWindowDate: string | null; latestAt: string | null;
}
interface Dim {
  dimension: string; label: string; source: OverviewSource; href: string; inCalendar: boolean;
  objects: Obj[]; summary: DaySummary[] | null; display: CardDisplay; latestAt: string | null; note: string | null;
}
interface KV { key: string; count: number; usd: string }
interface Funds { deposits: KV[]; withdrawalsByStatus: KV[]; withdrawalsByPayout: KV[] }
interface Todos { mine: number; unclaimed: number; pendingReview: number; overdue: number }
interface Metrics {
  unresolved: { total: AmountAgg; bySeverity: { severity: Severity; agg: AmountAgg }[] };
  today: { day: string; opened: AmountAgg; closed: AmountAgg };
  handling: HandlingTime[];
  trend: TrendDay[];
  unrecoverable: UnrecoverableRow[];
  /** 以「确认不追回」关闭的单总数与合计(T41:空态判据用它,不再看按通道那张表空不空)。 */
  unrecoverableTotal: { count: number; usdCents: string; usdUnknownCount: number };
  autoMatch: AutoMatchRate;
}

/**
 * 「确认不追回累计」表空的时候写什么(T41 走查前修复第 4 条)。那张表只列**出过调节表**的通道(已接受项 X04,不改),
 * 所以「表空」≠「一张都没有」:真的一张都没有才写「还没有……」;有单则写实际张数与合计,并说明为什么没按通道列出。
 */
function unrecoverableEmptyText(t: Metrics['unrecoverableTotal']): string {
  if (t.count === 0) return '还没有以「确认不追回」关闭的差错单';
  const unknown = t.usdUnknownCount > 0 ? `(另有 ${t.usdUnknownCount} 张没有美元金额,未计入)` : '';
  return `已有 ${t.count} 张以「确认不追回」关闭,不追回合计 ${fmtUsd(t.usdCents)}${unknown};它们所在的通道还没出过余额调节表,这里暂不按通道列出,到差错台「已关闭」里查看`;
}
interface LastRun { sourceKind: 'THIRD_PARTY' | 'SAME_SOURCE' | null; fallbackReason: string | null }
interface Source {
  sourceKey: string; kind: SourceKind; network: string | null; label: string; href: string | null;
  display: SourceDisplay; verdictReason: string | null; lastAttemptAt: string | null; lastOkAt: string | null;
  successRate7d: { attempts: number; successes: number; pct: number | null };
  failureReason: string | null; quota: SourceQuota | null; keyStatus: SourceKeyStatus; lastRun: LastRun | null;
}
interface Overview {
  tzOffsetMin: number; todos: Todos; board: { from: string; to: string; days: string[]; dimensions: Dim[] }; funds: Funds;
  metrics: Metrics; sources: Source[];
}

type LoadState =
  | { kind: 'loading' }
  | { kind: 'forbidden'; reason: string }
  | { kind: 'error'; reason: string }
  | { kind: 'ready'; data: Overview };

function StateTag({ dimension, display }: { dimension: string; display: CardDisplay | DayCellDisplay }) {
  const t = tagOf(overviewTagKey(dimension, display));
  return t ? <Tag color={t.color}>{t.text}</Tag> : null;
}

// ── 待办 ─────────────────────────────────────────────────────────────────────────
// 四个数都是差错台页签角标同一个函数(`viewCounts`)算的;「待复核」就是审批待办里那批差错关单复核,不另算。
// 卡单(待打款 / 已广播未确认 / 长时间确认中)归资金监控页,这里只给链接。
function TodoCard({ todos }: { todos: Todos }) {
  const item = (label: string, n: number, danger = false) => (
    <a href={EXCEPTIONS_PAGE_PATH} style={{ display: 'inline-block', minWidth: 120 }}>
      <Text type="secondary">{label}</Text>{' '}
      <Text strong type={danger && n > 0 ? 'danger' : undefined} style={{ fontSize: 18 }}>{n}</Text>
    </a>
  );
  return (
    <Card title="待办" size="small" style={{ marginBottom: 16 }}
      extra={<a href="/admin/reconciliation/monitor">卡在半路的钱去「资金监控」看</a>}>
      <Space size="large" wrap>
        {item('我的差错', todos.mine)}
        {item('待认领', todos.unclaimed)}
        {item('待复核', todos.pendingReview)}
        {item('超期', todos.overdue, true)}
      </Space>
    </Card>
  );
}

// ── 维度卡片 ──────────────────────────────────────────────────────────────────────
function DimensionCard({ d }: { d: Dim }) {
  const T = useAdminTime();
  return (
    <Card size="small" style={{ height: '100%' }}
      title={<Space size={6}><Text strong>{d.dimension}</Text><Text>{d.label}</Text></Space>}
      extra={<a href={d.href}>去看</a>}>
      <Space direction="vertical" size={4} style={{ width: '100%' }}>
        <Space size={8} wrap>
          <StateTag dimension={d.dimension} display={d.display} />
          {d.source === 'batch'
            ? <Text type="secondary" style={{ fontSize: 12 }}>{d.latestAt ? `最近一批 ${T.dateTime(d.latestAt)}` : '—'}</Text>
            : d.source === 'daily'
              ? <Text type="secondary" style={{ fontSize: 12 }}>读时汇总,不做判定</Text>
              : <SnapshotAt label="最近一轮" at={d.latestAt} periodMs={RECON_WINDOW_PERIOD_MS} emptyText="区间内没跑过" />}
        </Space>
        {d.note && <Text type="secondary" style={{ fontSize: 12 }}>{d.note}</Text>}
        {d.objects.length === 0 && d.source !== 'batch' && <Text type="secondary" style={{ fontSize: 12 }}>本站还没有这一维度的对象</Text>}
        {d.objects.map((o) => (
          <div key={o.key} style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
            <Text ellipsis style={{ maxWidth: 200 }} title={o.label}>{o.label}</Text>
            <Space size={4}>
              {o.latestWindowDate && <Text type="secondary" style={{ fontSize: 12 }}>{o.latestWindowDate}</Text>}
              <Tooltip title={o.degradedReason ?? undefined}><span><StateTag dimension={d.dimension} display={o.display} /></span></Tooltip>
            </Space>
          </div>
        ))}
      </Space>
    </Card>
  );
}

function DimensionCards({ dims }: { dims: Dim[] }) {
  return (
    <Card title="维度卡片" size="small" style={{ marginBottom: 16 }}
      extra={<Text type="secondary" style={{ fontSize: 12 }}>取每个对象最近一个窗口日的结论;不是「一致」的一律不显示绿</Text>}>
      <Row gutter={[12, 12]}>
        {dims.map((d) => <Col key={d.dimension} xs={24} md={12} xl={8} xxl={6}><DimensionCard d={d} /></Col>)}
      </Row>
    </Card>
  );
}

// ── 对账日历 ──────────────────────────────────────────────────────────────────────
interface CalCell { display: DayCellDisplay; tip: ReactNode }
interface CalRow { key: string; dimension: string; label: string; href: string | null; muted: boolean; cells: CalCell[]; children?: CalRow[] }

function stateText(dimension: string, display: DayCellDisplay): string {
  return tagOf(overviewTagKey(dimension, display))?.text ?? '没跑';
}

function objectCell(dimension: string, day: string, c: Cell | null): CalCell {
  if (!c) return { display: 'blank', tip: `${day} · 没有结论` };
  const lines = [`${day} · ${stateText(dimension, c.state)}`];
  if (c.counts) lines.push(`一致 ${c.counts.consistent} · 不一致 ${c.counts.mismatch} · 核不了 ${c.counts.unresolvable} · 待判 ${c.counts.pending}`);
  if (c.runs > 1) lines.push(`这一天落过 ${c.runs} 行,显示最新一行`);
  if (c.note) lines.push(c.note);
  return { display: c.state, tip: <>{lines.map((l) => <div key={l}>{l}</div>)}</> };
}

function summaryCell(dimension: string, day: string, s: DaySummary): CalCell {
  const display = dayCellDisplay(s);
  if (display === 'blank') return { display, tip: `${day} · 没跑(留空,不是一致)` };
  const lines = [`${day} · ${stateText(dimension, display)}`, `${s.present} 个对象有结论(取最差)`];
  if (s.missing > 0) lines.push(`${s.missing} 个已接入的对象没有这一天的结论`);
  return { display, tip: <>{lines.map((l) => <div key={l}>{l}</div>)}</> };
}

// 一格恒定一个定高的框(有色标 / 留空都一样高)—— 行高不随「这一天跑没跑」变(admin-design「一格里元素的数量不许随数据变」)。
const SWATCH_BOX = { display: 'flex', alignItems: 'center', justifyContent: 'center', height: 22 } as const;

function Swatch({ dimension, cell }: { dimension: string; cell: CalCell }) {
  const t = tagOf(overviewTagKey(dimension, cell.display));
  return (
    <Tooltip title={cell.tip}>
      <div style={SWATCH_BOX} data-cell={t ? cell.display : 'blank'} aria-label={t?.text ?? '没跑'}>
        {t && <Tag color={t.color} style={{ width: 28, height: 18, marginInlineEnd: 0 }} />}
      </div>
    </Tooltip>
  );
}

function CalendarLegend() {
  const keys: string[] = ['RECON_MATCHED', 'RECON_MISMATCH', 'RECON_RUN_CIRCUIT_OPEN', 'FUEL_UNKNOWN', 'RECON_RUN_PENDING', 'RECON_OVERVIEW_PARTIAL'];
  return (
    <Space size={4} wrap>
      {keys.map((k) => { const t = tagOf(k); return t ? <Tag key={k} color={t.color}>{t.text}</Tag> : null; })}
      <Text type="secondary" style={{ fontSize: 12 }}>空白 = 没跑</Text>
    </Space>
  );
}

function ReconCalendar({ board }: { board: Overview['board'] }) {
  const { days } = board;
  const rows = useMemo<CalRow[]>(() => board.dimensions.filter((d) => d.inCalendar && d.summary).map((d) => {
    const children = d.objects.map((o) => ({
      key: `${d.dimension}|${o.key}`, dimension: d.dimension, href: null, muted: !o.connected,
      label: o.connected ? o.label : `${o.label}(未接入对账)`,
      cells: days.map((day, i) => objectCell(d.dimension, day, o.cells[i] ?? null)),
    }));
    return {
      key: d.dimension, dimension: d.dimension, label: `${d.dimension} ${d.label}`, href: d.href, muted: false,
      cells: days.map((day, i) => summaryCell(d.dimension, day, (d.summary ?? [])[i])),
      ...(children.length > 0 ? { children } : {}),
    };
  }), [board, days]);

  const columns = useMemo<ColumnsType<CalRow>>(() => [
    {
      title: '维度 / 对象', dataIndex: 'label', key: 'label', width: COL_TEXT, fixed: 'left' as const, ellipsis: true,
      render: (_: unknown, r: CalRow) => (r.href
        ? <a href={r.href} title={r.label}>{r.label}</a>
        : <Text type={r.muted ? 'secondary' : undefined} title={r.label}>{r.label}</Text>),
    },
    ...days.map((day, i) => ({
      title: day.slice(5), key: day, width: COL.calDay, align: 'center' as const,
      render: (_: unknown, r: CalRow) => <Swatch dimension={r.dimension} cell={r.cells[i]} />,
    })),
  ], [days]);

  return (
    <Card title="对账日历" size="small" style={{ marginBottom: 16 }} extra={<CalendarLegend />}>
      <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 8 }}>
        {board.from} 至 {board.to}。每格取这一天最新一轮的结论(含历史回补);一行汇总取当天各链 / 通道里最差的,点行首展开到逐链 / 逐通道。
        加密按本站时区切日,法币按通道日切;今天的窗口要等日界过后才核,所以今天通常是空的。
      </Text>
      <AdminTable<CalRow> ghost rowKey="key" columns={columns} dataSource={rows} pagination={false}
        scroll={{ x: sumColumnWidths(columns) }} locale={{ emptyText: <AdminEmpty text="没有按日出结论的对账维度" /> }} />
    </Card>
  );
}

// ── 金额指标(第②段)──────────────────────────────────────────────────────────────
// 口径(PO 定,D-614):未核平金额 = 未关闭差错单差额的**绝对值合计**(正负不相抵),差额为空的单**单列「金额未知」、不当 0**;
// 自动匹配率**按笔数**(系统自动匹配不记金额);今日按本站时区;平均处理时长只算人工关闭;趋势与日历同一个区间。
// 每块恒定三行(标题 · 主数 · 说明),没有值写「—」—— 格子高度不随数据变。
const SEVERITY_WORD: Record<Severity, string> = { CRITICAL: STATUS_TAGS.RECON_EXC_SEVERITY_CRITICAL.text, NORMAL: STATUS_TAGS.RECON_EXC_SEVERITY_NORMAL.text };
const mono = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontVariantNumeric: 'tabular-nums' } as const;

function Tile({ label, value, sub, danger = false }: { label: ReactNode; value: ReactNode; sub: ReactNode; danger?: boolean }) {
  return (
    <Card size="small" style={{ height: '100%' }}>
      <div><Text type="secondary">{label}</Text></div>
      <div style={{ fontSize: 20, lineHeight: '30px', ...mono }}><Text strong type={danger ? 'danger' : undefined}>{value}</Text></div>
      <div><Text type="secondary" style={{ fontSize: 12 }}>{sub}</Text></div>
    </Card>
  );
}

const unknownText = (a: AmountAgg) => `${a.unknownCount} 张金额未知`;

function MetricsCard({ m, from, to }: { m: Metrics; from: string; to: string }) {
  const sev = (s: Severity) => m.unresolved.bySeverity.find((x) => x.severity === s)?.agg ?? { count: 0, absUsd: '0', unknownCount: 0 };
  const hd = (s: Severity) => m.handling.find((x) => x.severity === s) ?? { severity: s, closedCount: 0, avgSeconds: null };
  const am = m.autoMatch;
  const tiles: { key: string; label: ReactNode; value: ReactNode; sub: ReactNode; danger?: boolean }[] = [
    ...(['CRITICAL', 'NORMAL'] as const).map((s) => ({
      key: `u-${s}`, label: `未核平金额 · ${SEVERITY_WORD[s]}`, value: formatUsd(sev(s).absUsd), danger: s === 'CRITICAL' && sev(s).count > 0,
      sub: `${sev(s).count} 张未关闭 · 其中 ${unknownText(sev(s))}(不当 0)`,
    })),
    { key: 'open', label: `今日新增(${m.today.day})`, value: `${m.today.opened.count} 张`, sub: `${formatUsd(m.today.opened.absUsd)} · ${unknownText(m.today.opened)}` },
    { key: 'close', label: '今日关闭(含自愈)', value: `${m.today.closed.count} 张`, sub: `${formatUsd(m.today.closed.absUsd)} · ${unknownText(m.today.closed)}` },
    {
      key: 'auto', label: '自动匹配率(按笔数)', value: am.ratePct === null ? '—' : `${am.ratePct.toFixed(1)}%`,
      sub: `${am.matched} / ${am.total} 笔一致 · ${am.dimensions.join(' ')}`,
    },
    {
      key: 'hd', label: '平均处理时长(人工关闭)', value: `${durationText(hd('CRITICAL').avgSeconds)} / ${durationText(hd('NORMAL').avgSeconds)}`,
      sub: `${SEVERITY_WORD.CRITICAL} / ${SEVERITY_WORD.NORMAL} · 区间内关闭 ${hd('CRITICAL').closedCount} / ${hd('NORMAL').closedCount} 张`,
    },
  ];

  const trendRows = useMemo(() => [...m.trend].reverse(), [m.trend]);
  const trendCols = useMemo<ColumnsType<TrendDay>>(() => [
    { title: '日期', dataIndex: 'day', key: 'day', width: COL.money, render: (v: string) => <span style={mono}>{v}</span> },
    { title: '新增(张)', key: 'on', width: COL.num, align: 'right' as const, render: (_: unknown, r: TrendDay) => <span style={mono}>{r.opened.count}</span> },
    { title: '新增金额', key: 'oa', width: COL.money, align: 'right' as const, render: (_: unknown, r: TrendDay) => <span style={mono}>{formatUsd(r.opened.absUsd)}</span> },
    { title: '关闭(张)', key: 'cn', width: COL.num, align: 'right' as const, render: (_: unknown, r: TrendDay) => <span style={mono}>{r.closed.count}</span> },
    { title: '关闭金额', key: 'ca', width: COL.money, align: 'right' as const, render: (_: unknown, r: TrendDay) => <span style={mono}>{formatUsd(r.closed.absUsd)}</span> },
    {
      title: '金额未知(增 / 关)', key: 'uk', width: COL.money, align: 'right' as const,
      render: (_: unknown, r: TrendDay) => <span style={mono} title="新增 / 关闭里金额未知的张数(不计入金额)">{r.opened.unknownCount} / {r.closed.unknownCount}</span>,
    },
  ], []);
  const unrecCols = useMemo<ColumnsType<UnrecoverableRow>>(() => [
    { title: '通道', dataIndex: 'label', key: 'label', width: COL_NAME, ellipsis: true, render: (v: string) => <a href="/admin/reconciliation/close" title={v}>{v}</a> },
    { title: '累计(正 = 平台多出,负 = 平台损失)', dataIndex: 'totalText', key: 'total', width: COL_NAME + COL.num, align: 'right' as const, render: (v: string) => <span style={mono}>{v}</span> },
    { title: '计入(张)', dataIndex: 'count', key: 'count', width: COL.num, align: 'right' as const, render: (v: number) => <span style={mono}>{v}</span> },
    { title: '折不进(张)', dataIndex: 'excludedCount', key: 'ex', width: COL.num, align: 'right' as const, render: (v: number) => <span style={mono}>{v}</span> },
  ], []);

  return (
    <Card title="金额指标" size="small" style={{ marginBottom: 16 }}
      extra={<Text type="secondary" style={{ fontSize: 12 }}>差额取绝对值合计(正负不相抵);金额未知的单单列,不当 0</Text>}>
      <Row gutter={[12, 12]}>
        {tiles.map((t) => <Col key={t.key} xs={24} md={12} xl={8} xxl={4}><Tile label={t.label} value={t.value} sub={t.sub} danger={t.danger} /></Col>)}
      </Row>
      <Row gutter={[12, 12]} style={{ marginTop: 12 }}>
        <Col xs={24} xxl={14}>
          <Text strong>每日新增 / 关闭</Text>
          <Text type="secondary" style={{ fontSize: 12, marginLeft: 8 }}>{from} 至 {to},按本站时区分日;关闭含自愈</Text>
          <AdminTable<TrendDay> ghost rowKey="day" columns={trendCols} dataSource={trendRows}
            pagination={{ pageSize: 10, showSizeChanger: false, hideOnSinglePage: true }}
            scroll={{ x: sumColumnWidths(trendCols) }} locale={{ emptyText: <AdminEmpty text="区间内没有日期" /> }} />
        </Col>
        <Col xs={24} xxl={10}>
          <Text strong>确认不追回累计</Text>
          <Text type="secondary" style={{ fontSize: 12, marginLeft: 8 }}>按通道 × 代币单位,不折美元</Text>
          <AdminTable<UnrecoverableRow> ghost rowKey="channelKey" columns={unrecCols} dataSource={m.unrecoverable} pagination={false}
            scroll={{ x: sumColumnWidths(unrecCols) }} locale={{ emptyText: <AdminEmpty text={unrecoverableEmptyText(m.unrecoverableTotal)} /> }} />
        </Col>
      </Row>
    </Card>
  );
}

// ── 数据源(第②段)──────────────────────────────────────────────────────────────
// 健不健康只有一个判据(`sourceHealthVerdict`:成功率 < 90% 或 24 小时没成功 → 降级黄;从没尝试过 → 未启用,不给绿)。
// key 只有「已配置 / 未配置 / 来源」三样 —— 接口从不下发原文。额度用量只在链上取数(CHAIN)行。
function lastRunText(r: Source): string {
  if (r.kind !== 'chain_third') return '—';
  const lr = r.lastRun;
  if (!lr || lr.sourceKind === null) return '还没跑过';
  return lr.sourceKind === 'THIRD_PARTY' ? '第三方' : '回落同源';
}

function SourcesCard({ rows }: { rows: Source[] }) {
  const T = useAdminTime();
  const columns = useMemo<ColumnsType<Source>>(() => [
    {
      // 「Tron Nile (测试网) · 第三方(TronScan)」这类名字 COL_NAME 放不下(实机量过:180 时「同源 / 第三方」被截掉),
      // 按余额调节页金额列的先例取 COL_NAME + COL.num。
      title: '数据源', dataIndex: 'label', key: 'label', width: COL_NAME + COL.num, fixed: 'left' as const, ellipsis: true,
      render: (v: string, r: Source) => (r.href ? <a href={r.href} title={`${v}(${r.sourceKey})`}>{v}</a> : <Text title={r.sourceKey}>{v}</Text>),
    },
    {
      title: '状态', key: 'display', width: COL.tag,
      render: (_: unknown, r: Source) => {
        const t = tagOf(SOURCE_TAG[r.display]);
        return <Tooltip title={r.verdictReason ?? undefined}><span>{t ? <Tag color={t.color}>{t.text}</Tag> : r.display}</span></Tooltip>;
      },
    },
    { title: '最近成功', key: 'ok', width: COL.datetime, render: (_: unknown, r: Source) => <span style={mono}>{T.dateTime(r.lastOkAt, '从没成功过')}</span> },
    {
      title: '7 日成功率', key: 'rate', width: COL.money, align: 'right' as const,
      render: (_: unknown, r: Source) => <span style={mono}>{r.successRate7d.pct === null ? '—' : `${r.successRate7d.pct.toFixed(1)}%(${r.successRate7d.successes}/${r.successRate7d.attempts})`}</span>,
    },
    {
      // 最近一次失败的原文优先;没失败却是黄 / 灰(24 小时没成功、从没尝试过)时写判据给的原因 —— 否则黄灯旁边一片「—」,运营看不出为什么黄。
      title: '原因', key: 'fail', width: COL_TEXT, ellipsis: true,
      render: (_: unknown, r: Source) => {
        const why = r.failureReason ?? r.verdictReason;
        return <Text type={r.failureReason ? 'danger' : why ? 'warning' : 'secondary'} title={why ?? undefined}>{why ?? '—'}</Text>;
      },
    },
    { title: '额度用量(链上)', key: 'quota', width: COL_TEXT, ellipsis: true, render: (_: unknown, r: Source) => <Text title={quotaText(r.quota)}>{quotaText(r.quota)}</Text> },
    { title: 'key', key: 'key', width: COL_NAME, render: (_: unknown, r: Source) => <Text type={r.keyStatus && !r.keyStatus.configured && !r.keyStatus.optional ? 'warning' : undefined}>{keyStatusText(r.keyStatus)}</Text> },
    {
      title: '最近一轮实际来源', key: 'lastRun', width: COL.tag,
      render: (_: unknown, r: Source) => <Text title={r.lastRun?.fallbackReason ?? undefined}>{lastRunText(r)}</Text>,
    },
  ], [T]);
  return (
    <Card title="数据源" size="small" style={{ marginBottom: 16 }}
      extra={<Text type="secondary" style={{ fontSize: 12 }}>近 7 日成功率低于 90% 或 24 小时没成功过 → 降级;key 只显示配没配、谁配的</Text>}>
      <AdminTable<Source> ghost rowKey="sourceKey" columns={columns} dataSource={rows} pagination={false}
        scroll={{ x: sumColumnWidths(columns) }} locale={{ emptyText: <AdminEmpty text="本站还没有任何对账数据源(没有开启的链、也没有跑过余额查询 / 调节表)" /> }} />
    </Card>
  );
}

// ── 充提按状态三栏(旧「对账管理」页原样搬来,D-610)─────────────────────────────────
const FUNDS_TITLE = '充提按状态';

function DepositWithdrawalStatusPanel({ d }: { d: Funds }) {
  // #17①:原始枚举直出运营读不懂 —— 查已登记的状态词表(`STATUS_TAGS`,全后台同一份)。
  // 充值按状态走 `depositStatusKey`(`DEPOSIT_` 前缀);提现出款态走 `payoutStatusKey`(`PAYOUT_` 前缀);
  // 提现按单据态与通用生命周期档同名同义,走裸键。
  const statusWord = (key: string) => (STATUS_TAGS as Record<string, { text: string }>)[key]?.text ?? key;
  const line = (x: KV, keyFn: (k: string) => string = (k) => k) =>
    <div key={x.key}><Text type="secondary">{statusWord(keyFn(x.key))}</Text>:&nbsp;{x.count} 笔&nbsp;<span style={{ fontFamily: 'monospace' }}>{formatUsd(x.usd)}</span></div>;
  const none = <div><Text type="secondary">—</Text></div>;
  const empty = !d.deposits.length && !d.withdrawalsByPayout.length && !d.withdrawalsByStatus.length;
  return (
    <Card title={FUNDS_TITLE} size="small" style={{ marginBottom: 16 }}>
      {empty
        ? <AdminEmpty text="本站还没有任何充值单或提现单" />
        : (
          <Space size="large" wrap align="start">
            <div><Text strong>充值(按状态)</Text>{d.deposits.length ? d.deposits.map((x) => line(x, depositStatusKey)) : none}</div>
            <div><Text strong>提现(按出款态)</Text>{d.withdrawalsByPayout.length ? d.withdrawalsByPayout.map((x) => line(x, payoutStatusKey)) : none}</div>
            <div><Text strong>提现(按单据态)</Text>{d.withdrawalsByStatus.length ? d.withdrawalsByStatus.map((x) => line(x)) : none}</div>
          </Space>
        )}
    </Card>
  );
}

// ── 页面 ─────────────────────────────────────────────────────────────────────────
export function ReconciliationClient({ from, to }: { from: string | null; to: string | null }) {
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const load = useCallback(async () => {
    const qs = from && to ? `?${new URLSearchParams({ from, to }).toString()}` : '';
    let res: Response;
    try {
      res = await fetch(`/api/admin/reconciliation/overview${qs}`);
    } catch {
      setState({ kind: 'error', reason: '网络错误,请稍后点「刷新」重试' });
      return;
    }
    let json: { ok: boolean; data?: Overview; error?: string };
    try {
      json = await res.json();
    } catch {
      setState({ kind: 'error', reason: '响应格式异常,请稍后点「刷新」重试' });
      return;
    }
    if (json.ok && json.data) { setState({ kind: 'ready', data: json.data }); return; }
    if (res.status === 403) { setState({ kind: 'forbidden', reason: json.error ?? '无权限' }); return; }
    setState({ kind: 'error', reason: json.error ?? '加载失败' });
  }, [from, to]);
  useEffect(() => { void load(); }, [load]);

  return (
    <div>
      <AdminPageHeader title="对账总览"
        desc="今天要处理的差错、未核平的钱有多少、各对账维度的当前结论、最近 30 天哪天哪个维度没核平或没跑、数据源健不健康。这里只汇总不判定,点进各页处理。"
        extra={<Button onClick={() => { setState({ kind: 'loading' }); void load(); }}>刷新</Button>} />
      {state.kind === 'loading' && <Card loading style={{ marginBottom: 16 }} />}
      {state.kind === 'forbidden' && <Alert type="info" showIcon message="没有权限查看对账总览" description={state.reason} />}
      {state.kind === 'error' && <Alert type="error" showIcon message="加载失败" description={state.reason} />}
      {state.kind === 'ready' && (
        <>
          <AdminBlockErrorBoundary label="待办"><TodoCard todos={state.data.todos} /></AdminBlockErrorBoundary>
          <AdminBlockErrorBoundary label="金额指标">
            <MetricsCard m={state.data.metrics} from={state.data.board.from} to={state.data.board.to} />
          </AdminBlockErrorBoundary>
          <AdminBlockErrorBoundary label="维度卡片"><DimensionCards dims={state.data.board.dimensions} /></AdminBlockErrorBoundary>
          <AdminBlockErrorBoundary label="对账日历"><ReconCalendar board={state.data.board} /></AdminBlockErrorBoundary>
          <AdminBlockErrorBoundary label="数据源"><SourcesCard rows={state.data.sources} /></AdminBlockErrorBoundary>
          <AdminBlockErrorBoundary label={FUNDS_TITLE}>
            <DepositWithdrawalStatusPanel d={state.data.funds} />
          </AdminBlockErrorBoundary>
        </>
      )}
    </div>
  );
}
