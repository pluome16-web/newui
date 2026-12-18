'use client';
import { useCallback, useState } from 'react';
import dayjs, { type Dayjs } from 'dayjs';
import { Alert, Card, DatePicker, Descriptions, Popover, Segmented, Select, Space, Table, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { COL, COL_NAME, COL_TEXT, sumColumnWidths } from '@/lib/adminColumnWidths';
import {
  AdminPageHeader, AdminEmpty, AdminTable, AdminBlockErrorBoundary, FilterBar, StatusTag, useAdminTime, reconSheetOutcomeKey,
} from '@/components/admin';
import {
  CLOSE_API_PATH, CLOSE_MAX_SPAN_DAYS, closeHref, outcomeCounts, OUTCOME_TEXT, SHEET_OUTCOMES,
  type CloseQuery, type RefLink, type SheetItemView, type SheetOutcomeCode, type SheetView,
} from '@/lib/reconBalanceSheetViewSpec';

const { Text, Link } = Typography;

// 「余额调节」页(T15 第③段,PRD §4.8 · T10 页;战役「对账优化」)。回答运营一个问题:
// **每个通道每天,账上应该有多少 ⇔ 链上国库 / 通道商户余额实际有多少,中间差的是哪几笔?**
// 只读:读第②段定时任务落好的调节表,不现算;每一项链到它原本所在的页面(差错台单张 · 提现 · 资金追踪 · 出金登记),不复制那些页面的操作。

export interface ClosePageJson {
  range: { from: string; to: string };
  query: CloseQuery;
  channels: { channelKey: string; label: string; latestDay: string }[];
  rows: SheetView[];
}

type LoadState = { kind: 'ready'; data: ClosePageJson } | { kind: 'error'; reason: string; data: ClosePageJson };

const mono = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontVariantNumeric: 'tabular-nums' } as const;
const OUTCOME_FILTER: Array<{ value: SheetOutcomeCode | 'ALL'; label: string }> = [
  { value: 'ALL', label: '全部' }, ...SHEET_OUTCOMES.map((o) => ({ value: o, label: OUTCOME_TEXT[o] })),
];

export function CloseClient({ initial }: { initial: ClosePageJson }) {
  const [state, setState] = useState<LoadState>({ kind: 'ready', data: initial });
  const [loading, setLoading] = useState(false);
  const data = state.data;

  const load = useCallback(async (q: CloseQuery) => {
    setLoading(true);
    window.history.replaceState(null, '', closeHref(q));
    const sp = new URLSearchParams();
    if (q.from) sp.set('from', q.from);
    if (q.to) sp.set('to', q.to);
    if (q.channelKey) sp.set('channel', q.channelKey);
    if (q.outcome) sp.set('outcome', q.outcome);
    try {
      const res = await fetch(`${CLOSE_API_PATH}?${sp.toString()}`);
      const json = await res.json() as { ok: boolean; data?: ClosePageJson; error?: string };
      setState((s) => (json.ok && json.data ? { kind: 'ready', data: json.data } : { kind: 'error', reason: json.error ?? '查询失败', data: s.data }));
    } catch {
      setState((s) => ({ kind: 'error', reason: '网络错误,请重试', data: s.data }));
    } finally {
      setLoading(false);
    }
  }, []);

  const q: CloseQuery = { ...data.query, from: data.range.from, to: data.range.to };
  const rangeValue: [Dayjs, Dayjs] = [dayjs(data.range.from), dayjs(data.range.to)];
  const counts = outcomeCounts(data.rows);

  return (
    <div>
      <AdminPageHeader
        title="余额调节"
        desc="每个通道每天:账上应该有多少(我方应有)⇔ 链上国库 / 通道商户余额实际有多少(对方实有),中间的差逐项列明。平 = 差额都解释清了;不平 = 已建严重差错单;核不了 = 有数取不到(写明原因,不当 0)。只读,由定时任务每小时算好落表。"
      />
      <Card>
        <FilterBar>
          <DatePicker.RangePicker
            value={rangeValue} allowClear={false}
            onChange={(v) => { if (v && v[0] && v[1]) void load({ ...q, from: v[0].format('YYYY-MM-DD'), to: v[1].format('YYYY-MM-DD') }); }}
          />
          <Select<string>
            style={{ width: 240 }} allowClear placeholder="全部通道" value={q.channelKey ?? undefined}
            onChange={(v) => { void load({ ...q, channelKey: v ?? null }); }}
            options={data.channels.map((c) => ({ value: c.channelKey, label: c.label }))}
          />
          <Segmented
            value={q.outcome ?? 'ALL'} options={OUTCOME_FILTER}
            onChange={(v) => { void load({ ...q, outcome: v === 'ALL' ? null : v as SheetOutcomeCode }); }}
          />
          <Text type="secondary" style={{ fontSize: 12 }}>一次最多 {CLOSE_MAX_SPAN_DAYS} 天 · 加密按租户日界、法币按通道日切</Text>
        </FilterBar>
        {state.kind === 'error' && <Alert type="warning" showIcon message="查不了" description={state.reason} style={{ marginBottom: 12 }} />}
        <div style={{ marginBottom: 12 }}>
          <Text type="secondary">
            {data.range.from} 至 {data.range.to} · 共 {data.rows.length} 张:平 {counts.BALANCED} · 不平 {counts.UNBALANCED} · 核不了 {counts.UNRESOLVABLE}。
            调节式:我方应有 + Σ(方向 × 调节项)= 调节后我方 ⇔ 对方实有。
          </Text>
        </div>
        <AdminBlockErrorBoundary label="余额调节表">
          <SheetTable rows={data.rows} loading={loading} />
        </AdminBlockErrorBoundary>
      </Card>
    </div>
  );
}

function SheetTable({ rows, loading }: { rows: SheetView[]; loading: boolean }) {
  const T = useAdminTime();
  const columns: ColumnsType<SheetView> = [
    // 日期列固定在左:表宽超过可视宽(1350 / 1440 屏)横滚时日期一直在;并且 antd 只在「有固定列」时把展开行的内容
    // 钉成可视宽度(sticky),否则展开后的明细跟着整张表一样宽、右半截(链接列)要横滚才看得到(2026-09-29 实机)。
    { title: '日期', dataIndex: 'windowDate', key: 'windowDate', width: COL.tag, fixed: 'left' as const, render: (v: string) => <span style={mono}>{v}</span> },
    {
      title: '通道', dataIndex: 'channelLabel', key: 'channel', width: COL_NAME, ellipsis: { showTitle: false },
      render: (v: string, r) => <Tooltip title={`${r.channelKey}(${r.dimension})`} placement="topLeft"><span>{v}</span></Tooltip>,
    },
    {
      title: '截止时刻', dataIndex: 'cutoffAt', key: 'cutoffAt', width: COL.datetime,
      render: (v: string | null, r) => (v ? T.cell(v) : <Tooltip title={r.cutoffNote}><Text type="warning">没有截止时刻</Text></Tooltip>),
    },
    {
      title: '块号', dataIndex: 'blockNumber', key: 'blockNumber', width: COL.tag,
      render: (v: string | null, r) => (v ? <span style={mono}>{v}</span> : <Tooltip title={r.family === 'fiat' ? '法币通道没有块号' : r.cutoffNote}><Text type="secondary">—</Text></Tooltip>),
    },
    {
      title: '我方(应有)', dataIndex: 'oursText', key: 'ours', width: COL_NAME, align: 'right' as const,
      render: (v: string) => (v === '取不到' ? <Text type="warning">取不到</Text> : <span style={mono}>{v}</span>),
    },
    {
      title: '对方(实有)', dataIndex: 'theirsText', key: 'theirs', width: COL_NAME, align: 'right' as const,
      render: (v: string) => (v === '取不到' ? <Text type="warning">取不到</Text> : <span style={mono}>{v}</span>),
    },
    {
      // 结论固定在右:1350 / 1440 屏表内横滚时,平 / 不平 / 核不了始终看得见(scroll.x = 列宽之和,不会盖住左邻列)。
      title: '结论', key: 'outcome', width: COL_TEXT, fixed: 'right' as const, ellipsis: { showTitle: false },
      render: (_: unknown, r) => (
        <Tooltip title={r.outcomeDetail} placement="topLeft">
          <span><StatusTag status={reconSheetOutcomeKey(r.outcome)} fallback={r.outcomeText} /><Text type={r.outcome === 'BALANCED' ? 'secondary' : undefined}>{r.outcomeDetail}</Text></span>
        </Tooltip>
      ),
    },
  ];
  return (
    <AdminTable<SheetView>
      ghost
      rowKey="id"
      columns={columns}
      dataSource={rows}
      loading={loading}
      pagination={false}
      scroll={{ x: sumColumnWidths(columns, COL.select) }}
      locale={{ emptyText: <AdminEmpty text="这段日期里还没有调节表 —— 定时任务每小时一轮:加密通道在窗口日结束约 25 小时后出表,法币通道在当天余额快照拍到后出表。" /> }}
      expandable={{ columnWidth: COL.select, expandedRowRender: (r) => <SheetDetail sheet={r} /> }}
    />
  );
}

function RefLinks({ links, more }: { links: RefLink[]; more: number }) {
  if (links.length === 0) {
    return <Tooltip title={more > 0 ? `${more} 张没有逐张引用(只计数)` : '这一项是汇总数,没有逐张单据'}><Text type="secondary">—</Text></Tooltip>;
  }
  const content = (
    <div style={{ maxHeight: 320, overflowY: 'auto', minWidth: 260 }}>
      {links.map((l) => (
        <div key={`${l.type}:${l.id}`} style={{ padding: '2px 0' }}>
          {l.href
            ? <Tooltip title={l.note ?? undefined} placement="left"><a href={l.href} target="_blank" rel="noreferrer">{l.label} <span style={mono}>…{l.short}</span></a></Tooltip>
            : <Tooltip title={l.note ?? undefined} placement="left"><Text type="secondary">{l.label} <span style={mono}>…{l.short}</span>(无链接)</Text></Tooltip>}
        </div>
      ))}
      {more > 0 ? <Text type="secondary" style={{ fontSize: 12 }}>另有 {more} 张只计数、未逐张列出(每项最多带 200 条引用)</Text> : null}
    </div>
  );
  return (
    <Popover content={content} title="逐张" trigger="click" placement="left">
      {/* 用文字链而不是按钮:按钮比纯文字高 5px,有链接的行与「—」的行高低不齐(2026-09-29 实机 38 / 43) */}
      <Link>{links.length + more} 张 ▾</Link>
    </Popover>
  );
}

function SheetDetail({ sheet }: { sheet: SheetView }) {
  const T = useAdminTime();
  const itemColumns: ColumnsType<SheetItemView> = [
    {
      title: '细类', dataIndex: 'label', key: 'label', width: COL_TEXT + COL.tag, ellipsis: { showTitle: false },
      render: (v: string, r) => <Tooltip title={r.why} placement="topLeft"><span>{r.standing ? <Text strong>{v}</Text> : v}</span></Tooltip>,
    },
    {
      title: '方向', dataIndex: 'direction', key: 'direction', width: COL.tag,
      render: (v: SheetItemView['direction'], r) => (
        <Text type={v === 'note' ? 'secondary' : undefined}><span style={mono}>{v === 'note' ? '·' : v === '+' ? '+' : '−'}</span> {r.directionText}</Text>
      ),
    },
    {
      title: '金额', dataIndex: 'amountText', key: 'amount', width: COL_NAME + COL.num, align: 'right' as const,
      render: (v: string, r) => (r.unknownAmountCount > 0 ? <Text type="warning">{v}</Text> : <span style={mono}>{v}</span>),
    },
    { title: '张数', dataIndex: 'count', key: 'count', width: COL.num, align: 'right' as const, render: (v: number) => <span style={mono}>{v}</span> },
    { title: '链接', key: 'links', width: COL.tag, render: (_: unknown, r) => <RefLinks links={r.links} more={r.moreRefs} /> },
  ];
  return (
    <div style={{ padding: '4px 0' }}>
      {sheet.outcome === 'UNRESOLVABLE' && (
        <Alert
          type="warning" showIcon style={{ marginBottom: 12 }}
          message={`核不了:${sheet.unresolvedReason}`}
          description="这张表不建差错单,已记进数据源健康与调度降级黄灯;数取到后下一轮定时任务会重算。取不到的数写「取不到」,不当 0。"
        />
      )}
      {sheet.outcome === 'UNBALANCED' && (
        <Alert
          type="error" showIcon style={{ marginBottom: 12 }}
          message={`不平:${sheet.outcomeDetail}`}
          description="调节项解释不完这笔差额,已建严重差错单「调节表不平」(每通道每天一张);差错处置后下一轮重算,平了自动关单。"
          action={sheet.unbalancedExceptionLink?.href
            ? <a href={sheet.unbalancedExceptionLink.href} target="_blank" rel="noreferrer">去差错单 …{sheet.unbalancedExceptionLink.short}</a>
            : <Text type="secondary">差错单还没查到</Text>}
        />
      )}
      {sheet.itemsError && <Alert type="warning" showIcon message={sheet.itemsError} style={{ marginBottom: 12 }} />}
      <Descriptions size="small" column={3} bordered style={{ marginBottom: 12 }}>
        <Descriptions.Item label="我方应有">{sheet.oursText}</Descriptions.Item>
        <Descriptions.Item label="调节后我方">{sheet.adjustedText ?? (sheet.outcome === 'UNRESOLVABLE' ? '核不了' : '—')}</Descriptions.Item>
        <Descriptions.Item label="对方实有">{sheet.theirsText}</Descriptions.Item>
        <Descriptions.Item label="截止时刻">{sheet.cutoffAt ? T.dateTime(sheet.cutoffAt) : sheet.cutoffNote}</Descriptions.Item>
        <Descriptions.Item label="块号">{sheet.blockNumber ?? (sheet.family === 'fiat' ? '法币通道没有块号' : '—')}</Descriptions.Item>
        <Descriptions.Item label="算于">
          {T.dateTime(sheet.computedAt)}{sheet.versions > 1 ? `(本日共算 ${sheet.versions} 次,显示最新一次)` : ''}
        </Descriptions.Item>
        {sheet.coverage && (
          <>
            <Descriptions.Item label="国库地址实读">{sheet.coverage.treasuryText}</Descriptions.Item>
            <Descriptions.Item label="充值地址段(取 D04 应有额)">{sheet.coverage.depositSegmentText}</Descriptions.Item>
            <Descriptions.Item label="D04 轮次">{sheet.coverage.d04Text}</Descriptions.Item>
            <Descriptions.Item label="D04 覆盖">{sheet.coverage.coverageText}</Descriptions.Item>
            <Descriptions.Item label="覆盖存疑">{sheet.coverage.doubtText}</Descriptions.Item>
          </>
        )}
      </Descriptions>
      <Table<SheetItemView>
        size="small"
        rowKey="kind"
        columns={itemColumns}
        dataSource={sheet.items}
        pagination={false}
        scroll={{ x: sumColumnWidths(itemColumns) }}
        locale={{ emptyText: <AdminEmpty text={sheet.outcome === 'UNRESOLVABLE' ? '这张表没有调节项 —— 它核不了,原因见上' : '这张表没有调节项:我方应有与对方实有直接相等'} /> }}
      />
    </div>
  );
}
