'use client';
import { useCallback, useEffect, useState } from 'react';
import { COL, COL_NAME, COL_NOTE, COL_TEXT, sumColumnWidths } from '@/lib/adminColumnWidths';
import { Alert, App, Button, Card, Drawer, Input, Space, Table, Tag, Typography, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { AdminTable, AdminEmpty, RefreshButton, useAdminTime, STATUS_TAGS, StatusTag, statementOutcomeKey } from '@/components/admin';

const { Paragraph, Text } = Typography;

// 「流水文件核对」页签(T11a,战役「对账优化」)。导入卡片 · 本次结果 · 对账批次三块从旧「对账管理」页
// (`../ReconciliationClient.tsx`)**原样搬来,行为一字不变**,接口仍是 `/api/admin/settlements`。
// 本段新增的只有两样:批次表每列写宽度(D-444),以及「查看明细」—— 历史批次的逐行结果此前只在导入那一次的
// 响应里出现,之后再也看不到;现在读 `/api/admin/settlements/[id]/lines`。
//
// 逐行结果的中文词**只有一份**:`STATUS_TAGS` 里的 `STMT_*` 五项(经 `statementOutcomeKey`),
// 导入当次的结果表、批次表计数、明细抽屉三处都走 `<StatusTag status={statementOutcomeKey(o)} />`。

/** 五种只读核对结果各多少行(T5,战役「对账优化」)。 */
type StatementOutcome = 'MATCHED' | 'AMOUNT_MISMATCH' | 'AWAITING_CREDIT' | 'SUSPENSE' | 'DOUBLE_CLAIM';
const STMT_OUTCOMES: readonly StatementOutcome[] = ['MATCHED', 'AMOUNT_MISMATCH', 'AWAITING_CREDIT', 'SUSPENSE', 'DOUBLE_CLAIM'];
const outcomeText = (k: StatementOutcome) => STATUS_TAGS[statementOutcomeKey(k) as keyof typeof STATUS_TAGS].text;

interface Batch {
  id: string;
  channel: string;
  source: string;
  status: string;
  total: number;
  /** true = 导入即入账时期落库的历史批次(outcome 全空,那时结算导入还会直接入账)。 */
  legacy: boolean;
  counts: Record<StatementOutcome, number>;
  createdAt: string;
}

/**
 * 结算导入的逐行结果(T5 第②段:改只读核对)。**没有「已入账」这一档** ——
 * 流水只做只读核对,一分不入账(D-414 ④);对不上的进差错台。口径与服务端 `StatementImportOutcome` 一致。
 */
interface ImportLine { reference: string; amount: string; currency: string; outcome: StatementOutcome; matchedOrderId: string | null; reason: string | null }
interface ImportResult { batchId: string; total: number; counts: Record<StatementOutcome, number>; lines: ImportLine[] }

/** 历史批次明细的一行(`/api/admin/settlements/[id]/lines`)。`outcome` 为空 = 导入即入账时期的历史行。 */
interface DetailLine { id: string; reference: string | null; amount: string; currency: string; outcome: StatementOutcome | null; matchedOrderId: string | null; exceptionId: string | null }

type DetailState =
  | { kind: 'closed' }
  | { kind: 'loading'; batch: Batch }
  | { kind: 'error'; batch: Batch; reason: string }
  | { kind: 'ready'; batch: Batch; lines: DetailLine[] };

const mono = (v: string) => <span style={{ fontFamily: 'monospace', fontSize: 12 }}>{v}</span>;
const shortCopy = (v: string | null) => v
  ? <Text copyable={{ text: v }} style={{ fontFamily: 'monospace', fontSize: 12 }}>{v.slice(0, 10)}…</Text>
  : <Text type="secondary">—</Text>;

const detailColumns: ColumnsType<DetailLine> = [
  { title: '订单号 / 付款参考', dataIndex: 'reference', width: COL_TEXT, ellipsis: true, render: (v: string | null) => v ? mono(v) : <Text type="secondary">—</Text> },
  { title: '金额', dataIndex: 'amount', width: COL.money, align: 'right' as const, render: (v: string) => <span style={{ fontFamily: 'monospace' }}>{v}</span> },
  { title: '币种', dataIndex: 'currency', width: COL.num },
  { title: '结果', dataIndex: 'outcome', width: COL.tag, render: (o: StatementOutcome | null) => o ? <StatusTag status={statementOutcomeKey(o)} /> : <Tag>导入即入账时期</Tag> },
  { title: '关联订单', dataIndex: 'matchedOrderId', width: COL.shortId, render: (v: string | null) => shortCopy(v) },
  {
    // 短 id + 复制图标 + 「去差错台」一行放下要约 190px:只给 `shortId`(160)会折成两行,实机量到行高 41 / 59 混排。
    title: '关联差错单', dataIndex: 'exceptionId', width: COL.shortId + COL.num,
    render: (v: string | null) => v
      ? <Space size={4}>{shortCopy(v)}<a href="/admin/reconciliation/exceptions">去差错台</a></Space>
      : <Text type="secondary">—</Text>,
  },
];

export function StatementFileTab() {
  const T = useAdminTime();
  const { message } = App.useApp();
  const { token } = theme.useToken();
  // `Space.Addon` 的默认样式与旧 `addonBefore` 不同(底色深一档、内边距多 1px、且会被输入框挤到折行)。
  // 按 antd Input 自己算 addon 的那两个 token 还原,外观与改前一致(M08 要求外观不变)。
  const addonStyle = { flex: 'none', whiteSpace: 'nowrap', paddingInline: token.paddingSM - token.lineWidth, background: token.colorFillAlter } as const;
  const [batches, setBatches] = useState<Batch[]>([]);
  const [loading, setLoading] = useState(false);
  const [channel, setChannel] = useState('mock-fiat-bank');
  const [source, setSource] = useState('银行对账单');
  const [lines, setLines] = useState('');
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const [detail, setDetail] = useState<DetailState>({ kind: 'closed' });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/settlements');
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '加载失败');
      setBatches(json.data.batches);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [message]);

  useEffect(() => { load(); }, [load]);

  // Prefill the import box with this tenant's not-yet-credited fiat orders
  // (simulates a bank file listing each received payment to be confirmed).
  async function prefillPending() {
    const res = await fetch('/api/admin/deposits?method=FIAT&status=CREATED');
    const json = await res.json();
    if (!json.ok) return message.error('拉取待到账订单失败');
    const text = (json.data.orders as { id: string; requestedAmount: string; requestedCurrency: string }[])
      .map((o) => `${o.id},${o.requestedAmount},${o.requestedCurrency}`).join('\n');
    if (!text) return message.info('没有待到账订单');
    setLines(text);
  }

  async function doImport() {
    const parsed = lines.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
      const [reference, amount, currency] = l.split(',').map((s) => s.trim());
      return { reference, amount, currency: currency || 'CNY' };
    }).filter((l) => l.reference && l.amount);
    if (parsed.length === 0) return message.warning('请填写结算明细(每行:订单号/付款参考,金额,币种)');
    setImporting(true);
    setImportResult(null);
    try {
      const res = await fetch('/api/admin/settlements', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ channel, source, lines: parsed }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '导入失败');
      const d = json.data as ImportResult;
      setImportResult(d);
      const summary = STMT_OUTCOMES.map((k) => `${outcomeText(k)} ${d.counts[k]}`).join(' · ');
      message.success(`核对完成:共 ${d.total} 行 · ${summary}`);
      setLines('');
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '导入失败');
    } finally {
      setImporting(false);
    }
  }

  async function openDetail(batch: Batch) {
    setDetail({ kind: 'loading', batch });
    let res: Response;
    try {
      res = await fetch(`/api/admin/settlements/${encodeURIComponent(batch.id)}/lines`);
    } catch {
      setDetail({ kind: 'error', batch, reason: '网络错误,请重试' });
      return;
    }
    let json: { ok: boolean; data?: { lines: DetailLine[] }; error?: string };
    try {
      json = await res.json();
    } catch {
      setDetail({ kind: 'error', batch, reason: '响应格式异常,请重试' });
      return;
    }
    if (json.ok && json.data) { setDetail({ kind: 'ready', batch, lines: json.data.lines }); return; }
    setDetail({ kind: 'error', batch, reason: json.error ?? '加载失败' });
  }

  const columns: ColumnsType<Batch> = [
    { title: '渠道', width: COL.tag, dataIndex: 'channel' },
    { title: '来源', width: COL_NAME, dataIndex: 'source', ellipsis: true },
    { title: '明细数', width: COL.num, dataIndex: 'total' },
    {
      // 这一列是这张表存在的理由(这一批对上了多少、哪几类对不上)—— 不截断,标签多了换行(`COL_NOTE` 档)。
      // 实测标签宽 51~73px:四类同时出现一行放得下,五类全出现才折成两行。
      title: '核对结果', key: 'counts', width: COL_NOTE,
      render: (_, r) => r.legacy
        ? <Tag>导入即入账时期的批次</Tag>
        : (
          <Space size={4} wrap>
            {STMT_OUTCOMES.filter((k) => r.counts[k] > 0).map((k) => (
              <StatusTag key={k} status={statementOutcomeKey(k)} text={`${outcomeText(k)} ${r.counts[k]}`} />
            ))}
          </Space>
        ),
    },
    // 「已对平 / 部分」两种短标签实测 ≤ 52px,`COL.num` 放得下;省下的 30 让整表在 1440 屏不横滚。
    { title: '状态', width: COL.num, dataIndex: 'status', render: (s: string) => s === 'RECONCILED' ? <Tag color="green">已对平</Tag> : <Tag color="gold">部分</Tag> },
    { title: '时间', width: COL.datetime, dataIndex: 'createdAt', render: (v: string) => T.cell(v) },
    {
      title: '操作', key: 'ops', width: COL.ops(1), fixed: 'right',
      render: (_, r) => <a onClick={() => openDetail(r)}>查看明细</a>,
    },
  ];

  return (
    <div>
      <Card title="导入结算文件" style={{ marginBottom: 16 }}>
        <Space style={{ marginBottom: 12 }} wrap>
          {/* antd 5.29 起 Input 自带的前置标签写法已弃用(控制台常驻一条告警,G1 验收 M08);按它指的 `Space.Compact` +
              `Space.Addon` 写,标签仍在框前、整组仍 240 宽。 */}
          <Space.Compact style={{ width: 240 }}>
            <Space.Addon style={addonStyle}>渠道</Space.Addon>
            <Input value={channel} onChange={(e) => setChannel(e.target.value)} />
          </Space.Compact>
          <Space.Compact style={{ width: 240 }}>
            <Space.Addon style={addonStyle}>来源</Space.Addon>
            <Input value={source} onChange={(e) => setSource(e.target.value)} />
          </Space.Compact>
          <Button onClick={prefillPending}>拉取待到账订单</Button>
        </Space>
        <Input.TextArea
          rows={5}
          value={lines}
          onChange={(e) => setLines(e.target.value)}
          placeholder="每行一条结算明细,格式:订单号或付款参考,金额,币种&#10;例如:cmxxx...,100,CNY"
          style={{ fontFamily: 'monospace', marginBottom: 12 }}
        />
        <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 12 }}>
          只读核对,一分不入账:逐行标「已匹配 / 金额不符 / 待到账 / 挂账 / 重复认领」,对不上的进差错台。要给玩家入账,请在「充值订单」页对单笔点「确认到账」。
        </Text>
        <Button type="primary" loading={importing} onClick={doImport}>核对</Button>
      </Card>

      {importResult && (
        <Card title="本次核对结果" style={{ marginBottom: 16 }} extra={<Button size="small" onClick={() => setImportResult(null)}>关闭</Button>}>
          <Paragraph style={{ marginBottom: 12 }}>
            共 {importResult.total} 行:{STMT_OUTCOMES.map((k) => (
              <span key={k}>{outcomeText(k)} <b>{importResult.counts[k]}</b>{k !== 'DOUBLE_CLAIM' ? ' · ' : ''}</span>
            ))}
          </Paragraph>
          <Table<ImportLine & { _rowKey: string }> size="small" rowKey="_rowKey"
            dataSource={importResult.lines.map((r, i) => ({ ...r, _rowKey: `${r.reference}-${i}` }))}
            pagination={{ pageSize: 10, hideOnSinglePage: true, showSizeChanger: false }}
            locale={{ emptyText: <AdminEmpty text="这一批没有明细行" /> }}
            columns={[
              { title: '订单号 / 付款参考', dataIndex: 'reference', width: COL.shortId * 2, ellipsis: true, render: (v: string) => mono(v) },
              { title: '金额', key: 'amount', width: COL.money, render: (_: unknown, r: ImportLine) => <span style={{ fontFamily: 'monospace' }}>{r.amount} {r.currency}</span> },
              { title: '结果', dataIndex: 'outcome', width: COL.tag, render: (o: StatementOutcome) => <StatusTag status={statementOutcomeKey(o)} /> },
              { title: '原因', dataIndex: 'reason', width: COL_NAME * 2, ellipsis: true, render: (v: string | null) => v ?? <Text type="secondary">—</Text> },
              {
                title: '操作', key: 'ops', width: COL.ops(1), fixed: 'right',
                render: (_: unknown, r: ImportLine) => r.outcome === 'MATCHED'
                  ? <Text type="secondary">—</Text>
                  : <a href="/admin/reconciliation/exceptions">去差错台</a>,
              },
            ]}
            scroll={{ x: COL.shortId * 2 + COL.money + COL.tag + COL_NAME * 2 + COL.ops(1) }} />
        </Card>
      )}

      <Card title="对账批次" extra={<RefreshButton onClick={load} loading={loading} />}>
        <AdminTable<Batch> ghost rowKey="id" loading={loading} dataSource={batches} columns={columns}
          locale={{ emptyText: <AdminEmpty text="还没有对账批次 —— 导入渠道对账单后从这里开始核对" /> }} pagination={{ pageSize: 10 }}
          scroll={{ x: sumColumnWidths(columns) }} />
      </Card>

      <Drawer
        open={detail.kind !== 'closed'}
        onClose={() => setDetail({ kind: 'closed' })}
        width={sumColumnWidths(detailColumns) + 60}
        title={detail.kind === 'closed' ? '批次明细' : `批次明细 · ${detail.batch.source}(${detail.batch.total} 行)`}
        destroyOnHidden
      >
        {detail.kind === 'loading' && <Card loading variant="borderless" />}
        {detail.kind === 'error' && (
          <Alert type="error" showIcon message="加载失败" description={detail.reason}
            action={<Button size="small" onClick={() => openDetail(detail.batch)}>重试</Button>} />
        )}
        {detail.kind === 'ready' && (
          <>
            <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 8 }}>
              导入时逐行核对的结果(只读)。对不上的行挂着差错单,处置在差错台;同一件事后来的批次又出现时,指向的是同一张差错单。
            </Text>
            <Table<DetailLine> size="small" rowKey="id" dataSource={detail.lines} columns={detailColumns}
              pagination={{ pageSize: 20, hideOnSinglePage: true, showSizeChanger: false }}
              locale={{ emptyText: <AdminEmpty text="这一批没有明细行" /> }}
              scroll={{ x: sumColumnWidths(detailColumns) }} />
          </>
        )}
      </Drawer>
    </div>
  );
}
