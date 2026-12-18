'use client';
import { useCallback, useState } from 'react';
import { Alert, Button, Card, Descriptions, Input, Select, Tag, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { COL, COL_NAME, COL_NOTE, sumColumnWidths } from '@/lib/adminColumnWidths';
import {
  AdminPageHeader, AdminEmpty, AdminTable, AdminBlockErrorBoundary, FilterBar, StatusTag, usdCell, useAdminTime,
  depositStatusKey, payoutStatusKey, reconExceptionStatusKey,
} from '@/components/admin';
import {
  TRACE_QUERY_TYPES, TRACE_TYPE_LABELS, TRACE_TYPE_HINTS, traceHref,
  type TraceQueryType, type TraceNodeKind, type TraceStatusDomain,
} from '@/lib/fundsTraceSpec';
import { ReportMissingModal, type ReportPrefill } from './ReportMissingModal';

const { Text } = Typography;

// 「资金追踪」页(T19a,PRD §5.1 T9;战役「对账优化」)。回答客服一个问题:**这一笔钱现在在哪、经过了什么?**
// 只读:每个节点链到它原本所在的页面,**不复制那些页面的操作按钮**。可见范围与充值订单页相同。

interface TraceNodeView {
  key: string; at: string; kind: TraceNodeKind; stage: string;
  status: { domain: TraceStatusDomain | null; value: string; text: string };
  usdCents: string | null; ref: string; detail: string; inferred: boolean;
  link: { href: string; label: string } | null; linkNote: string | null;
  facts: Record<string, string | null>;
}

export interface TraceData {
  query: { type: TraceQueryType; q: string };
  nodes: TraceNodeView[];
  players: { id: string; username: string }[];
  notices: string[];
  emptyText: string | null;
}

type TraceState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'error'; reason: string }
  | { kind: 'ready'; data: TraceData };

/** 状态 → 标签键:走各域自己的映射器(不在页面里拼键名);没有状态枚举的节点显示灰标签。 */
function statusCell(s: TraceNodeView['status']) {
  switch (s.domain) {
    case 'deposit': return <StatusTag status={depositStatusKey(s.value)} fallback={s.text} />;
    case 'payout': return <StatusTag status={payoutStatusKey(s.value)} fallback={s.text} />;
    case 'exception': return <StatusTag status={reconExceptionStatusKey(s.value)} fallback={s.text} />;
    case 'sweep': return <StatusTag status={`SWEEP_${s.value}`} fallback={s.text} />;
    case 'withdrawal': return <StatusTag status={s.value} fallback={s.text} />;
    default: return <Tag>{s.text}</Tag>;
  }
}

/** 明细字段的中文名(白名单字段由纯层决定;这里只翻译名字,认不出的原样显示)。 */
const FACT_LABELS: Readonly<Record<string, string>> = {
  id: '单号', method: '方式', channel: '渠道', status: '状态', reconStatus: '对账状态', requestedCurrency: '下单币种',
  requestedAmount: '下单金额', creditedUsdCents: '入账(美分)', network: '链', address: '收款地址', txHash: '交易哈希',
  logIndex: '日志序号', confirmations: '确认数', payerRef: '通道单号', createdAt: '创建时间', creditedAt: '入账时间',
  settledAt: '结算时间', factKey: '事实键', dimension: '维度', windowDate: '窗口日', sourceKind: '数据源', observedAt: '取到时间',
  type: '类型', fromAddress: '转出地址', toAddress: '转入 / 收款地址', usdCents: '金额(美分)', payoutStatus: '出款状态',
  amount: '金额(美分)', currency: '币种', updatedAt: '最后更新', kind: '细类', severity: '严重度', source: '来源',
  orderId: '关联订单', withdrawalId: '关联提现', sweepId: '关联归集', chainRef: '链上引用', diffUsdCents: '差额(美分)',
  firstSeenAt: '发现时间', closedAt: '关闭时间', closeReason: '关闭原因', action: '动作',
  // 键名加引号:这里是字段名的中文翻译,不是写审计的对象类型(`auditTargetTypeLabels` 守卫扫的是 `targetType: '…'` 写法)
  'targetType': '对象类型',
};

/** 「代玩家建单」弹窗的预填:当前查的是哈希 / 订单号就带上;只查到一个玩家就带上他的用户名。 */
function prefillOf(state: TraceState, networks: { value: string }[]): ReportPrefill {
  const data = state.kind === 'ready' ? state.data : null;
  const qt = data?.query.type;
  const hashNet = data?.nodes.find((n) => n.kind === 'deposit_order' && n.facts.network)?.facts.network ?? undefined;
  return {
    method: qt === 'order' ? 'fiat' : 'crypto',
    player: data && data.players.length === 1 ? data.players[0].username : '',
    network: hashNet && networks.some((x) => x.value === hashNet) ? hashNet : undefined,
    txHash: qt === 'hash' ? data!.query.q : '',
    orderRef: qt === 'order' ? data!.query.q : '',
  };
}

export function TraceClient({ initialQuery, initial, canReport, networks }: {
  /** 地址栏 `?type=&q=` 解析出来的查询(D-599);`null` = 没带或不合法,显示空搜索框。 */
  initialQuery: { type: TraceQueryType; q: string } | null;
  /** 带了合法参数时服务端已查好的首屏。 */
  initial: TraceData | null;
  /** 有 `deposits.reportMissing`(T19b,PO 定 B)才给「代玩家建单」按钮;没有就不渲染(与侧栏菜单同一口径:没权限的入口不出现)。 */
  canReport: boolean;
  /** 建单弹窗里可选的链(本环境开放的链)。 */
  networks: { value: string; label: string }[];
}) {
  const [type, setType] = useState<TraceQueryType>(initialQuery?.type ?? 'hash');
  const [q, setQ] = useState(initialQuery?.q ?? '');
  const [state, setState] = useState<TraceState>(initial ? { kind: 'ready', data: initial } : { kind: 'idle' });
  const [reporting, setReporting] = useState<ReportPrefill | null>(null);

  const search = useCallback(async (t: TraceQueryType, raw: string) => {
    const text = raw.trim();
    if (!text) { setState({ kind: 'error', reason: `请输入要查的${TRACE_TYPE_LABELS[t]}` }); return; }
    setState({ kind: 'loading' });
    // 地址栏跟着换成可分享的深链(不整页跳转)。
    window.history.replaceState(null, '', traceHref({ type: t, q: text }));
    let res: Response;
    try {
      res = await fetch(`/api/admin/reconciliation/trace?${new URLSearchParams({ type: t, q: text }).toString()}`);
    } catch {
      setState({ kind: 'error', reason: '网络错误,请重试' });
      return;
    }
    let json: { ok: boolean; data?: TraceData; error?: string };
    try { json = await res.json(); } catch { setState({ kind: 'error', reason: '响应格式异常' }); return; }
    if (json.ok && json.data) setState({ kind: 'ready', data: json.data });
    else setState({ kind: 'error', reason: json.error ?? '查询失败' });
  }, []);

  return (
    <div>
      <AdminPageHeader
        title="资金追踪"
        desc="按链上哈希、订单号、玩家或地址查一笔钱:从下单、链上观测、入账、归集到提现出款、差错单,按时间串成一条线。只读 —— 要处理请点节点去它所在的页面。"
      />
      <Card>
        <FilterBar>
          <Select<TraceQueryType>
            style={{ width: 130 }} value={type} onChange={setType}
            options={TRACE_QUERY_TYPES.map((t) => ({ value: t, label: TRACE_TYPE_LABELS[t] }))}
          />
          <Input.Search
            style={{ width: 520 }} allowClear value={q} placeholder={TRACE_TYPE_HINTS[type]}
            onChange={(e) => setQ(e.target.value)} onSearch={(v) => { void search(type, v); }}
            enterButton="查询" loading={state.kind === 'loading'}
          />
          {canReport && (
            <Button onClick={() => setReporting(prefillOf(state, networks))} data-report-open>代玩家建单</Button>
          )}
        </FilterBar>
        {reporting && (
          <ReportMissingModal
            open prefill={reporting} networks={networks}
            onClose={() => setReporting(null)}
            onDone={(r) => { setType(r.type); setQ(r.q); void search(r.type, r.q); }}
          />
        )}
        <AdminBlockErrorBoundary label="资金追踪">
          {state.kind === 'idle' && (
            <AdminEmpty text="输入一个哈希、单号、玩家或地址开始查。玩家说「钱没到」时,先让他给交易哈希或订单号 —— 按哈希查最准。" />
          )}
          {state.kind === 'loading' && <Card loading variant="borderless" />}
          {state.kind === 'error' && <Alert type="warning" showIcon message="查不了" description={state.reason} />}
          {state.kind === 'ready' && <TraceBody data={state.data} />}
        </AdminBlockErrorBoundary>
      </Card>
    </div>
  );
}

function TraceBody({ data }: { data: TraceData }) {
  const T = useAdminTime();
  const columns: ColumnsType<TraceNodeView> = [
    { title: '时刻', dataIndex: 'at', key: 'at', width: COL.datetime, render: (v: string) => T.cell(v) },
    { title: '环节', dataIndex: 'stage', key: 'stage', width: COL_NAME },
    { title: '状态', key: 'status', width: COL.tag, render: (_: unknown, r: TraceNodeView) => statusCell(r.status) },
    { title: '金额', dataIndex: 'usdCents', key: 'usdCents', width: COL.money, align: 'right' as const, render: (v: string | null) => usdCell(v) },
    {
      title: '单号 / 哈希', dataIndex: 'ref', key: 'ref', width: COL.shortId, ellipsis: true,
      render: (v: string) => <Text copyable={{ text: v }} style={{ fontFamily: 'monospace', fontSize: 12 }}>{v}</Text>,
    },
    {
      title: '依据', dataIndex: 'inferred', key: 'inferred', width: COL.tag,
      render: (v: boolean) => (v
        ? <Tooltip title="归集记录不带订单号,按同一充值地址、入账之后最近的一次归集推断"><Tag color="orange">推断</Tag></Tooltip>
        : <Tag>直接关联</Tag>),
    },
    {
      title: '说明', dataIndex: 'detail', key: 'detail', width: COL_NOTE, ellipsis: { showTitle: false },
      render: (v: string) => <Tooltip title={v} placement="topLeft"><span>{v}</span></Tooltip>,
    },
    {
      title: '去处', key: 'link', width: COL.tag,
      render: (_: unknown, r: TraceNodeView) => (r.link
        ? <Tooltip title={r.linkNote ?? undefined}><a href={r.link.href} target="_blank" rel="noreferrer">{r.link.label}</a></Tooltip>
        : <Tooltip title={r.linkNote ?? undefined}><Text type="secondary">—</Text></Tooltip>),
    },
  ];

  return (
    <>
      {data.players.length > 0 && (
        <div style={{ marginBottom: 12 }}>
          <Text type="secondary">涉及玩家:</Text>
          {data.players.map((p) => <Tag key={p.id}>{p.username}</Tag>)}
        </div>
      )}
      {data.notices.map((n) => <Alert key={n} type="info" showIcon message={n} style={{ marginBottom: 12 }} />)}
      {data.nodes.length === 0 ? (
        <AdminEmpty text={data.emptyText ?? '这个查询下没有可串起来的环节:只找到了玩家,还没有任何充值、提现或差错单。'} />
      ) : (
        <AdminTable<TraceNodeView>
          ghost
          rowKey="key"
          columns={columns}
          dataSource={data.nodes}
          pagination={false}
          scroll={{ x: sumColumnWidths(columns, COL.select) }}
          locale={{ emptyText: <AdminEmpty text="这个查询下没有可串起来的环节" /> }}
          expandable={{
            columnWidth: COL.select,
            expandedRowRender: (r) => (
              Object.keys(r.facts).length === 0
                ? <Text type="secondary">{r.detail}</Text>
                : (
                  <Descriptions size="small" column={2} bordered>
                    {Object.entries(r.facts).map(([k, v]) => (
                      <Descriptions.Item key={k} label={FACT_LABELS[k] ?? k}>
                        <span style={{ fontFamily: 'monospace', fontSize: 12, wordBreak: 'break-all' }}>{v ?? '—'}</span>
                      </Descriptions.Item>
                    ))}
                  </Descriptions>
                )
            ),
          }}
        />
      )}
    </>
  );
}
