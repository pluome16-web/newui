'use client';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Alert, Button, Space, Table, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { AdminEmpty, StatusTag, reconExceptionStatusKey, usdCell } from '@/components/admin';
import { COL, sumColumnWidths } from '@/lib/adminColumnWidths';
import { exceptionsDeepLinkHref } from '@/lib/reconExceptionDeepLinkSpec';
import { D04_ITEMS_DEFAULT_PAGE_SIZE, type D04ItemSection } from '@/lib/cryptoReconRunsViewSpec';
import { TimeCell, mono } from '../fiat/fiatRunsShared';

const { Text } = Typography;

// 「地址余额与冻结」页签一行展开后的明细(T9b,战役「对账优化」,D-572 第 5 条):
// 上半 = 这一天覆盖存疑的地址 × 代币(实读 / 应有 / 差额);下半 = 本链此刻被冻结的地址 × 代币(冻结金额 + 去差错台)。
// 两半各自分页、各取各的(接口 `/api/admin/reconciliation/crypto/d04-items`),不截断。

// ── 接口响应形状(`jsonOk` 序列化后:Date → ISO 串)──────────────────────────────────────
interface DoubtItem {
  observationId: string; factKey: string; address: string | null; tokenContract: string | null; symbol: string | null;
  actual: string | null; expected: string | null; diff: string | null;
  actualBaseUnits: string | null; expectedBaseUnits: string | null; diffBaseUnits: string | null; readAt: string | null; observedAt: string;
}
interface FrozenItem {
  exceptionId: string; status: string; windowDay: string | null; role: string | null; address: string | null; tokenContract: string | null;
  symbol: string | null; frozenAmount: string | null; frozenBaseUnits: string | null; frozenUsdCents: string | null; createdAt: string;
}
interface ItemsPage<T> { total: number; page: number; pageSize: number; items: T[] }
type PageState<T> = { kind: 'loading' } | { kind: 'error'; reason: string } | { kind: 'ready'; data: ItemsPage<T> };

function useItems<T>(network: string, windowDate: string, section: D04ItemSection) {
  const [page, setPage] = useState(1);
  const [state, setState] = useState<PageState<T>>({ kind: 'loading' });
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = new URLSearchParams({ network, windowDate, section, page: String(page), pageSize: String(D04_ITEMS_DEFAULT_PAGE_SIZE) });
      const res = await fetch(`/api/admin/reconciliation/crypto/d04-items?${q.toString()}`);
      const json = await res.json().catch(() => null) as { ok: boolean; data?: ItemsPage<T>; error?: string } | null;
      if (json?.ok && json.data) setState({ kind: 'ready', data: json.data });
      else setState({ kind: 'error', reason: json?.error ?? `加载失败(${res.status})` });
    } catch {
      setState({ kind: 'error', reason: '网络错误,请重试' });
    } finally {
      setLoading(false);
    }
  }, [network, windowDate, section, page]);
  useEffect(() => { void load(); }, [load]);
  return { state, loading, reload: load, page, setPage };
}

/** 地址缩写 + 复制(复制的是全文)。 */
function addrCell(v: string | null): ReactNode {
  if (!v) return <Text type="secondary">—</Text>;
  const short = v.length > 18 ? `${v.slice(0, 8)}…${v.slice(-6)}` : v;
  return <Text copyable={{ text: v }} style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12 }}>{short}</Text>;
}

/** 代币数(人看数),悬停给最小单位原值;取不到给「—」,不写 0。 */
function amountCell(text: string | null, baseUnits: string | null): ReactNode {
  if (text === null) return <Text type="secondary">—</Text>;
  return <Tooltip title={baseUnits === null ? undefined : `最小单位 ${baseUnits}`}>{mono(text)}</Tooltip>;
}

const doubtColumns: ColumnsType<DoubtItem> = [
  { title: '地址', dataIndex: 'address', width: COL.shortId, render: (v: string | null) => addrCell(v) },
  { title: '代币', dataIndex: 'symbol', width: COL.num, render: (v: string | null) => v ?? <Text type="secondary">—</Text> },
  { title: '实读', key: 'actual', width: COL.money, align: 'right' as const, render: (_: unknown, r) => amountCell(r.actual, r.actualBaseUnits) },
  { title: '应有', key: 'expected', width: COL.money, align: 'right' as const, render: (_: unknown, r) => amountCell(r.expected, r.expectedBaseUnits) },
  { title: '差额(实读 − 应有)', key: 'diff', width: COL.money, align: 'right' as const, render: (_: unknown, r) => amountCell(r.diff, r.diffBaseUnits) },
  { title: '读取时刻', dataIndex: 'readAt', width: COL.datetime, render: (v: string | null) => <TimeCell v={v} /> },
];

const frozenColumns: ColumnsType<FrozenItem> = [
  { title: '地址', dataIndex: 'address', width: COL.shortId, render: (v: string | null) => addrCell(v) },
  { title: '代币', dataIndex: 'symbol', width: COL.num, render: (v: string | null) => v ?? <Text type="secondary">—</Text> },
  { title: '地址类型', dataIndex: 'role', width: COL.num, render: (v: string | null) => (v === 'treasury' ? '国库' : v === 'deposit' ? '充值地址' : v ?? '—') },
  { title: '冻结金额', key: 'frozen', width: COL.money, align: 'right' as const, render: (_: unknown, r) => amountCell(r.frozenAmount, r.frozenBaseUnits) },
  { title: '折合', dataIndex: 'frozenUsdCents', width: COL.money, align: 'right' as const, render: (v: string | null) => (v === null ? <Text type="secondary">—</Text> : usdCell(v)) },
  { title: '差错单', dataIndex: 'status', width: COL.tag, render: (v: string) => <StatusTag status={reconExceptionStatusKey(v)} fallback={v} /> },
  {
    title: '处理', key: 'go', width: COL.num,
    render: (_: unknown, r) => <a href={exceptionsDeepLinkHref({ dimension: 'D04', kind: 'token_frozen', window: r.windowDay ?? undefined })}>去差错台</a>,
  },
];

function Section<T extends object>({ title, note, network, windowDate, section, columns, rowKey, empty }: {
  title: string; note: string; network: string; windowDate: string; section: D04ItemSection;
  columns: ColumnsType<T>; rowKey: keyof T & string; empty: string;
}) {
  const { state, loading, reload, page, setPage } = useItems<T>(network, windowDate, section);
  const data = state.kind === 'ready' ? state.data : null;
  return (
    <div data-d04-section={section} style={{ marginBottom: 12 }}>
      <Space size={8} style={{ marginBottom: 6 }}>
        <Text strong>{title}</Text>
        {data && <Text type="secondary">共 {data.total} 项</Text>}
        <Text type="secondary" style={{ fontSize: 12 }}>{note}</Text>
      </Space>
      {state.kind === 'error' && (
        <Alert type="error" showIcon style={{ marginBottom: 8 }} message="加载失败" description={state.reason}
          action={<Button size="small" onClick={() => void reload()}>重试</Button>} />
      )}
      <Table<T> size="small" rowKey={rowKey} loading={loading} dataSource={data?.items ?? []} columns={columns}
        scroll={{ x: sumColumnWidths(columns) }}
        locale={{ emptyText: <AdminEmpty text={empty} /> }}
        pagination={{ current: page, pageSize: D04_ITEMS_DEFAULT_PAGE_SIZE, total: data?.total ?? 0, hideOnSinglePage: true, showSizeChanger: false, onChange: setPage }} />
    </div>
  );
}

export function D04ItemsPanel({ network, windowDate }: { network: string; windowDate: string }) {
  return (
    <div>
      <Section<DoubtItem> title="覆盖存疑" section="doubt" network={network} windowDate={windowDate} columns={doubtColumns} rowKey="observationId"
        note="这一天实读余额与应有余额对不上的地址 × 代币(只记观测、不建单;同一项多次读取只列最新一次)"
        empty="这一天没有覆盖存疑的地址" />
      <Section<FrozenItem> title="被冻结" section="frozen" network={network} windowDate={windowDate} columns={frozenColumns} rowKey="exceptionId"
        note="本链此刻未关闭的冻结差错单(不按窗口日筛 —— 冻结是此刻的状态;关掉的单不再列出)"
        empty="本链此刻没有未关闭的冻结单" />
    </div>
  );
}
