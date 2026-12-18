'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, App, Button, Form, Input, Modal, Segmented, Select, Space, Typography } from 'antd';
import {
  AdminPageHeader, AdminEmpty, AdminQueryFilter, AdminTable, BulkBar, StatusTag, STATUS_TAGS, usdCell,
  reconExceptionStatusKey, reconExceptionSeverityKey,
} from '@/components/admin';
import { COL, COL_NAME, sumColumnWidths } from '@/lib/adminColumnWidths';
import { queryPick } from '@/lib/adminQuerySpec';
import type { ExceptionsInitialFilters } from '@/lib/reconExceptionDeepLinkSpec';
import {
  KIND_REGISTRY, CLOSE_REASON_REGISTRY, closeReasonAppliesToKind, closeReasonEntryOf, ageBracket,
  type ReconAgeBracket, type ReconExceptionKind, type ReconCloseReasonCode,
} from '@/lib/reconExceptionSpec';
import { ExceptionDetailDrawer } from './ExceptionDetailDrawer';
import { CircuitBreakBanner } from './CircuitBreakBanner';
import type { ReconExceptionRow, ReconOperatorOption } from './types';

const { Text } = Typography;

type View = 'mine' | 'unclaimed' | 'pendingReview' | 'overdue' | 'unidentifiedInflow' | 'all';

const VIEW_OPTIONS: Array<{ value: View; label: string }> = [
  { value: 'mine', label: '我的' },
  { value: 'unclaimed', label: '待认领' },
  { value: 'pendingReview', label: '待复核' },
  { value: 'overdue', label: '超期' },
  { value: 'unidentifiedInflow', label: '不明来款' },
  { value: 'all', label: '全部' },
];

const SOURCE_LABEL: Record<string, string> = { SYSTEM: '系统', SUPPORT: '客服代建', MANUAL: '人工新建' };
const AGE_LABEL: Record<ReconAgeBracket, string> = {
  WITHIN_1D: '1 天内', D1_3: '1–3 天', D3_7: '3–7 天', OVER_7D: '7 天以上',
};
const STATUS_OPTIONS = ['OPEN', 'CLAIMED', 'PENDING_REVIEW', 'CLOSED', 'AUTO_CLEARED'];

// 维度选项:从细类登记表反推出全部出现过的维度码(去重排序),不含 'ANY'。
// 本单没有维度名称登记表(该表要接了实际数据源的维度才有意义,不在 T4 触碰面内),
// 所以下拉只显示代码本身(如「D01」),不是拍脑袋的省略。
const DIMENSION_OPTIONS = Array.from(new Set(
  Object.values(KIND_REGISTRY).flatMap((entry) => (entry.dimensions === 'ANY' ? [] : entry.dimensions)),
)).sort();

const TABLE_X = sumColumnWidths([
  { width: COL.shortId }, { width: 160 }, { width: COL.tag2 }, { width: COL.tag },
  { width: COL.money }, { width: COL.tag }, { width: COL_NAME }, { width: COL.ops(2) },
], COL.select);

interface Filters {
  dimension?: string; kind?: string; severity?: 'CRITICAL' | 'NORMAL'; status?: string;
  source?: 'SYSTEM' | 'SUPPORT' | 'MANUAL'; ageBracket?: ReconAgeBracket; assigneeId?: string;
  windowDay?: string;
  /** 差错单 id(`?id=` 直达单张,T15 第③段)。表单里没有这一格:改筛选 / 重置后自然去掉。 */
  id?: string;
}

async function fetchJson(url: string, init?: RequestInit) {
  const res = await fetch(url, init);
  const json = await res.json();
  if (!json.ok) throw new Error(json.error || '操作失败');
  return json.data;
}

/**
 * `initialFilters`:差错台深链(`reconExceptionDeepLinkSpec`,T11b)解析出来的初始筛选。带了就**打开在「全部」视图**
 * —— 法币渠道对账页报的是「该窗口未关闭差错单数」,默认的「待认领」视图只含 OPEN,认领中 / 待复核的会被藏起来;
 * 「全部」一张都不藏(已关闭的也在,状态列看得见)。只影响打开那一刻,之后改筛选、重置、切视图照旧。
 *
 * `initialList`:带 `?id=` 直达单张时服务端已查好的首屏(T15 第③段)。那一张在列表里 → 详情抽屉直接打开;
 * 查不到(别的租户的 / 不存在)→ 列表为空,顶部写明「本租户查不到这张单」。
 */
export function ExceptionsClient({ meActorId, initialFilters = null, initialList = null }: {
  meActorId: string;
  initialFilters?: ExceptionsInitialFilters | null;
  initialList?: { rows: ReconExceptionRow[]; total: number } | null;
}) {
  const { message } = App.useApp();
  const [view, setView] = useState<View>(initialFilters ? 'all' : 'unclaimed');
  const [filters, setFilters] = useState<Filters>(initialFilters ?? {});
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [rows, setRows] = useState<ReconExceptionRow[]>(initialList?.rows ?? []);
  const [total, setTotal] = useState(initialList?.total ?? 0);
  const [loading, setLoading] = useState(!initialList);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [assignees, setAssignees] = useState<ReconOperatorOption[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [openId, setOpenId] = useState<string | null>(
    initialFilters?.id && initialList?.rows.some((r) => r.id === initialFilters.id) ? initialFilters.id : null,
  );
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkReassignOpen, setBulkReassignOpen] = useState(false);
  const [bulkCloseOpen, setBulkCloseOpen] = useState(false);
  const [reassignForm] = Form.useForm<{ newAssigneeId?: string }>();
  const [closeForm] = Form.useForm<{ reason?: string; note?: string }>();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set('view', view);
      params.set('page', String(page));
      params.set('pageSize', String(pageSize));
      for (const [k, v] of Object.entries(filters)) if (v) params.set(k, String(v));
      const data = await fetchJson(`/api/admin/reconciliation/exceptions?${params.toString()}`);
      setRows(data.rows);
      setTotal(data.total);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [view, page, pageSize, filters, message]);

  const loadMeta = useCallback(async () => {
    try {
      const data = await fetchJson('/api/admin/reconciliation/exceptions/meta');
      setCounts(data.counts);
      setAssignees(data.assignees);
    } catch {
      // 角标计数失败不阻塞列表本身,静默保留上一次的值
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { void loadMeta(); }, [loadMeta]);

  function onQuery(values: Record<string, unknown>) {
    setFilters({
      dimension: queryPick(values.dimension), kind: queryPick(values.kind),
      severity: queryPick(values.severity), status: queryPick(values.status),
      source: queryPick(values.source), ageBracket: queryPick(values.ageBracket),
      assigneeId: queryPick(values.assigneeId), windowDay: queryPick(values.windowDay),
    });
    setPage(1);
  }
  function onReset() { setFilters({}); setPage(1); }
  function onViewChange(v: View) { setView(v); setPage(1); setSelected([]); }

  async function quickClaim(id: string) {
    try {
      await fetchJson(`/api/admin/reconciliation/exceptions/${id}/claim`, { method: 'POST' });
      message.success('已认领');
      await load(); await loadMeta();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '认领失败');
    }
  }

  async function bulk(action: 'claim' | 'reassign' | 'close', extra?: Record<string, unknown>) {
    setBulkBusy(true);
    try {
      const data = await fetchJson('/api/admin/reconciliation/exceptions/bulk', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, ids: selected, ...extra }),
      });
      const results = data.results as Array<{ ok: boolean; message: string; status?: string }>;
      const failed = results.filter((r) => !r.ok);
      // T41 第 8 条:批量关闭时进了复核的单不说「处理成功」,分开说几张已关闭、几张已提交复核。
      const reviewed = action === 'close' ? results.filter((r) => r.ok && r.status === 'PENDING_REVIEW').length : 0;
      if (failed.length === 0 && reviewed > 0) {
        const closed = data.succeeded - reviewed;
        message.success(`${closed > 0 ? `${closed} 张已关闭,` : ''}${reviewed} 张已提交复核,等待第二人批准`);
      } else if (failed.length === 0) {
        message.success(`全部 ${data.succeeded} 张处理成功`);
      } else {
        message.warning(`${data.succeeded} 张成功、${failed.length} 张失败:${failed[0].message}${failed.length > 1 ? ` 等 ${failed.length} 条` : ''}`);
      }
      setSelected([]);
      await load(); await loadMeta();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '批量操作失败');
    } finally {
      setBulkBusy(false);
    }
  }

  const kindOptions = useMemo(() => {
    const dim = filters.dimension;
    return (Object.entries(KIND_REGISTRY) as Array<[ReconExceptionKind, typeof KIND_REGISTRY[ReconExceptionKind]]>)
      .filter(([, entry]) => !dim || entry.dimensions === 'ANY' || (entry.dimensions as readonly string[]).includes(dim))
      .map(([code, entry]) => ({ value: code, label: entry.label }));
  }, [filters.dimension]);

  // 批量关闭的原因下拉:按**当前勾选的第一张单**的细类算(服务端仍会按全部选中项各自校验,
  // 这里只是不让运营在下拉里选到一个注定整批被拒的原因)。选中项跨细类时给出提示,不猜。
  const bulkSelectedKind = rows.find((r) => r.id === selected[0])?.kind;
  const bulkCloseReasonOptions = useMemo(() => {
    if (!bulkSelectedKind) return [];
    return (Object.keys(CLOSE_REASON_REGISTRY) as ReconCloseReasonCode[])
      .filter((code) => closeReasonEntryOf(code).closesException && closeReasonAppliesToKind(code, bulkSelectedKind))
      .map((code) => ({ value: code, label: closeReasonEntryOf(code).label }));
  }, [bulkSelectedKind]);

  const columns = [
    {
      title: '单号', dataIndex: 'id', width: COL.shortId,
      render: (v: string) => <Text copyable={{ text: v }} style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12 }}>{v.slice(0, 10)}…</Text>,
    },
    {
      title: '维度 / 细类', dataIndex: 'dimension', width: 160,
      render: (_: unknown, r: ReconExceptionRow) => (
        <div>
          <div>{r.dimension}</div>
          <Text type="secondary" style={{ fontSize: 12 }}>{(KIND_REGISTRY as Record<string, { label: string }>)[r.kind]?.label ?? r.kind}</Text>
        </div>
      ),
    },
    {
      title: '严重度', dataIndex: 'severity', width: COL.tag2,
      render: (v: 'CRITICAL' | 'NORMAL', r: ReconExceptionRow) => (
        <Space size={4}>
          <StatusTag status={reconExceptionSeverityKey(v)} />
          {r.parkedSince ? <StatusTag status="RECON_EXC_PARKED" /> : null}
        </Space>
      ),
    },
    { title: '状态', dataIndex: 'status', width: COL.tag, render: (v: string) => <StatusTag status={reconExceptionStatusKey(v)} /> },
    { title: '差额', dataIndex: 'diffUsdCents', width: COL.money, align: 'right' as const, render: (v: string | null) => usdCell(v) },
    {
      title: '账龄', dataIndex: 'firstSeenAt', width: COL.tag,
      render: (v: string) => {
        const bracket = ageBracket(new Date(v), new Date());
        return <Text type={bracket === 'OVER_7D' ? 'danger' : undefined}>{AGE_LABEL[bracket]}</Text>;
      },
    },
    {
      title: '认领人', dataIndex: 'assigneeId', width: COL_NAME,
      render: (v: string | null) => v ? (v === meActorId ? '本人' : (assignees.find((a) => a.id === v)?.label ?? v)) : <Text type="secondary">—</Text>,
    },
    {
      title: '操作', width: COL.ops(2), fixed: 'right' as const,
      render: (_: unknown, r: ReconExceptionRow) => (
        <Space size={4}>
          <Button size="small" onClick={() => setOpenId(r.id)}>查看</Button>
          {r.status === 'OPEN' ? <Button size="small" type="link" onClick={() => quickClaim(r.id)}>认领</Button> : null}
        </Space>
      ),
    },
  ];

  const singleId = filters.id;
  const emptyText = singleId
    ? `本租户查不到单号 ${singleId} 的差错单`
    : view === 'all'
    ? '还没有差错单 —— 对账任务接入后,对不上的每一笔会出现在这里'
    : '这个视图下暂时没有差错单';

  return (
    <div>
      <AdminPageHeader title="差错台" desc="对不上的那几笔谁在管、管完没有 —— 认领、处置、关闭差错单都在这里。" />

      <CircuitBreakBanner onReleasedOrRerun={() => { void load(); void loadMeta(); }} />

      <Segmented
        value={view} onChange={(v) => onViewChange(v as View)}
        options={VIEW_OPTIONS.map((o) => ({ value: o.value, label: `${o.label}${counts[o.value] !== undefined ? `(${counts[o.value]})` : ''}` }))}
        style={{ marginBottom: 12 }}
      />

      <AdminQueryFilter<Record<string, unknown>> onQuery={onQuery} onReset={onReset} onRefresh={load} refreshing={loading}>
        <Form.Item name="dimension" label="维度" initialValue={initialFilters?.dimension}>
          <Select allowClear options={DIMENSION_OPTIONS.map((d) => ({ value: d, label: d }))} />
        </Form.Item>
        <Form.Item name="kind" label="细类" initialValue={initialFilters?.kind}>
          <Select allowClear options={kindOptions} showSearch optionFilterProp="label" />
        </Form.Item>
        <Form.Item name="severity" label="严重度">
          <Select allowClear options={['CRITICAL', 'NORMAL'].map((s) => ({ value: s, label: STATUS_TAGS[reconExceptionSeverityKey(s) as keyof typeof STATUS_TAGS]?.text ?? s }))} />
        </Form.Item>
        <Form.Item name="status" label="状态">
          <Select allowClear options={STATUS_OPTIONS.map((s) => ({ value: s, label: STATUS_TAGS[reconExceptionStatusKey(s) as keyof typeof STATUS_TAGS]?.text ?? s }))} />
        </Form.Item>
        <Form.Item name="source" label="来源">
          <Select allowClear options={Object.entries(SOURCE_LABEL).map(([v, label]) => ({ value: v, label }))} />
        </Form.Item>
        <Form.Item name="ageBracket" label="账龄档">
          <Select allowClear options={Object.entries(AGE_LABEL).map(([v, label]) => ({ value: v, label }))} />
        </Form.Item>
        <Form.Item name="assigneeId" label="认领人">
          <Select allowClear options={assignees.map((a) => ({ value: a.id, label: a.label }))} showSearch optionFilterProp="label" />
        </Form.Item>
        <Form.Item name="windowDay" label="窗口日" initialValue={initialFilters?.windowDay}>
          <Input allowClear placeholder="YYYY-MM-DD" />
        </Form.Item>
      </AdminQueryFilter>

      {singleId ? (
        <Alert
          type="info" showIcon style={{ marginBottom: 12 }}
          message={`只看单号 ${singleId} 这一张`}
          description="从余额调节页等处直达;改筛选、点「重置」或下面这个按钮就回到全部。"
          action={<Button size="small" onClick={() => { setFilters((f) => ({ ...f, id: undefined })); setPage(1); }}>看全部</Button>}
        />
      ) : null}

      <AdminTable<ReconExceptionRow>
        ghost rowKey="id" columns={columns} dataSource={rows} loading={loading}
        scroll={{ x: TABLE_X }}
        pagination={{
          current: page, pageSize, total, showSizeChanger: true, pageSizeOptions: [20, 50, 100],
          showTotal: (t) => `共 ${t} 条`,
          onChange: (p, ps) => { setPage(p); setPageSize(ps); },
        }}
        rowSelection={{ columnWidth: COL.select, selectedRowKeys: selected, preserveSelectedRowKeys: true, onChange: (keys) => setSelected(keys as string[]) }}
        locale={{ emptyText: <AdminEmpty text={emptyText} /> }}
      />

      <BulkBar
        count={selected.length}
        offPage={selected.filter((id) => !rows.some((r) => r.id === id)).length}
        onClear={() => setSelected([])}
        subject="差错单"
        noun="张"
      >
        <Button size="small" loading={bulkBusy} onClick={() => bulk('claim')}>批量认领</Button>
        <Button size="small" onClick={() => setBulkReassignOpen(true)}>批量转派</Button>
        <Button size="small" onClick={() => setBulkCloseOpen(true)}>批量关闭</Button>
      </BulkBar>

      {openId ? (
        <ExceptionDetailDrawer
          id={openId} assignees={assignees} meActorId={meActorId}
          onClose={() => setOpenId(null)}
          onChanged={() => { void load(); void loadMeta(); }}
        />
      ) : null}

      <Modal
        title="批量转派" open={bulkReassignOpen} onCancel={() => setBulkReassignOpen(false)} destroyOnHidden
        onOk={async () => { const v = await reassignForm.validateFields(); setBulkReassignOpen(false); await bulk('reassign', { newAssigneeId: v.newAssigneeId }); }}
      >
        <Text type="secondary">只许同维度同细类批量转派,不满足会整批拒绝并说明。</Text>
        <Form form={reassignForm} layout="vertical" preserve={false} style={{ marginTop: 12 }}>
          <Form.Item name="newAssigneeId" label="转派给" rules={[{ required: true, message: '请选择转派对象' }]}>
            <Select options={assignees.map((a) => ({ value: a.id, label: a.label }))} showSearch optionFilterProp="label" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="批量关闭" open={bulkCloseOpen} onCancel={() => setBulkCloseOpen(false)} destroyOnHidden
        onOk={async () => { const v = await closeForm.validateFields(); setBulkCloseOpen(false); await bulk('close', { reason: v.reason, note: v.note }); }}
      >
        <Text type="secondary">只许同维度同细类批量关闭;需要复核的单子会逐张进入待复核,其余直接关闭。</Text>
        <Form form={closeForm} layout="vertical" preserve={false} style={{ marginTop: 12 }}>
          <Form.Item name="reason" label="关闭原因" rules={[{ required: true, message: '请选择关闭原因' }]} extra="按下方原因关不掉的单会在结果里标记失败并说明原因">
            <Select placeholder="选择该细类适用的关闭原因" options={bulkCloseReasonOptions} />
          </Form.Item>
          <Form.Item name="note" label="关闭说明" rules={[{ required: true, whitespace: true, message: '请填写关闭说明' }]}>
            <Input.TextArea rows={3} maxLength={500} showCount />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}

