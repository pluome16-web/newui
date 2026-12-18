'use client';
import { useCallback, useEffect, useState } from 'react';
import { Alert, App, Badge, Button, DatePicker, Drawer, Modal, Select, Space, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import dayjs, { type Dayjs } from 'dayjs';
import { AdminEmpty, AdminTable, RefreshButton, StatusTag, reconBackfillStatusKey } from '@/components/admin';
import { COL, COL_NAME, COL_TEXT, sumColumnWidths } from '@/lib/adminColumnWidths';
import type { ReconRunState } from '@/lib/reconRunsViewSpec';
import {
  BACKFILL_PACE_NOTE, BACKFILL_SCOPE_TEXT, backfillEstimateText, isBackfillActive,
  type BackfillJobView, type BackfillTarget, type BackfillTargetOption,
} from '@/lib/reconBackfillSpec';
import { RUN_TAG, REASON_ELLIPSIS, TimeCell, mono } from './fiat/fiatRunsShared';
import { BackfillDiffCell, BackfillJobDetail, BackfillNoteCell } from './backfillCells';

const { Text } = Typography;

// 对账「历史回补」入口(T9c 第③段,战役「对账优化」,D-580 / D-581 口径 2:PO 定 A —— 加密 / 法币渠道对账页各一个按钮
// + 共用的「回补任务」抽屉,不新增菜单项)。接口 `/api/admin/reconciliation/backfill`(第②段):GET 列表 + 能回补的对象 +
// 不给回补的几项与原因 + 单次上限;POST 发起 / 取消。**这里不判任何东西**:能不能发起、为什么不能,一律以接口的回答为准,
// 原因原样显示(发起校验只此一份,在纯层 `validateBackfillStart`)。
//
// 抽屉里列的是**本租户全部**回补任务(不按页面分加密 / 法币):同一租户同一时间只能有一个没结束的任务,法币页的运营要看得见
// 挡住他的是哪个加密任务。

interface BackfillData {
  jobs: BackfillJobView[];
  targets: BackfillTargetOption[];
  unsupported: { code: string; label: string; why: string }[];
  maxDays: number;
}
type LoadState = { kind: 'loading' } | { kind: 'error'; reason: string } | { kind: 'ready'; data: BackfillData };

const API = '/api/admin/reconciliation/backfill';

async function postJson(body: unknown): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; error: string }> {
  try {
    const res = await fetch(API, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const json = await res.json().catch(() => null) as { ok?: boolean; data?: Record<string, unknown>; error?: string } | null;
    if (json?.ok) return { ok: true, data: json.data ?? {} };
    return { ok: false, error: json?.error ?? `操作失败(${res.status})` };
  } catch {
    return { ok: false, error: '网络错误,请重试' };
  }
}

function useBackfill() {
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(API);
      const json = await res.json().catch(() => null) as { ok: boolean; data?: BackfillData; error?: string } | null;
      if (json?.ok && json.data) setState({ kind: 'ready', data: json.data });
      else setState({ kind: 'error', reason: json?.error ?? `加载失败(${res.status})` });
    } catch {
      setState({ kind: 'error', reason: '网络错误,请重试' });
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  return { state, loading, reload: load };
}

/** 结论标签的中文:与结论表同一组词(登记表 `STATUS_TAGS` 经 `RUN_TAG`)。 */
const STATE_TEXT = Object.fromEntries(Object.entries(RUN_TAG).map(([k, v]) => [k, String(v.text)])) as Record<ReconRunState, string>;

const KIND_WORD: Record<BackfillTarget['kind'], { page: string; target: string }> = {
  CRYPTO: { page: '加密', target: '链' },
  FIAT: { page: '法币', target: '通道' },
};

/** 加密 / 法币渠道对账页页头右侧:「回补任务」+「历史回补」。 */
export function BackfillEntry({ kind }: { kind: BackfillTarget['kind'] }) {
  const { state, loading, reload } = useBackfill();
  const [modalOpen, setModalOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const data = state.kind === 'ready' ? state.data : null;
  const active = data?.jobs.filter((j) => isBackfillActive(j.status)).length ?? 0;
  return (
    <>
      <Space>
        <Badge count={active} size="small" title={`${active} 个任务还没结束`}>
          <Button onClick={() => { setDrawerOpen(true); void reload(); }}>回补任务</Button>
        </Badge>
        <Button type="primary" onClick={() => { setModalOpen(true); void reload(); }}>历史回补</Button>
      </Space>
      {modalOpen && (
        <BackfillStartModal kind={kind} state={state} onClose={() => setModalOpen(false)}
          onStarted={() => { setModalOpen(false); setDrawerOpen(true); void reload(); }} />
      )}
      <BackfillJobsDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} state={state} loading={loading} reload={reload} />
    </>
  );
}

// ── 发起弹窗 ───────────────────────────────────────────────────────────────────

function BackfillStartModal({ kind, state, onClose, onStarted }: {
  kind: BackfillTarget['kind']; state: LoadState; onClose: () => void; onStarted: () => void;
}) {
  const { message } = App.useApp();
  const data = state.kind === 'ready' ? state.data : null;
  const targets = (data?.targets ?? []).filter((t) => t.kind === kind);
  const [dimension, setDimension] = useState<string | undefined>(undefined);
  const [range, setRange] = useState<[Dayjs, Dayjs] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const chosen = dimension ?? targets[0]?.dimension;
  const from = range?.[0].format('YYYY-MM-DD');
  const to = range?.[1].format('YYYY-MM-DD');
  const estimate = from && to ? backfillEstimateText(from, to) : null;
  const word = KIND_WORD[kind];

  async function submit() {
    // 按钮不置灰(点不动又不说话的按钮运营只会以为页面坏了):没选全就在弹窗里直接说缺什么。
    if (!chosen) { setError(`本租户现在没有能回补的${word.target},发起不了`); return; }
    if (!from || !to) { setError('先选日期段(开始与结束两天都要选)'); return; }
    setSubmitting(true);
    setError(null);
    const r = await postJson({ action: 'start', dimension: chosen, fromDate: from, toDate: to });
    setSubmitting(false);
    if (!r.ok) { setError(r.error); return; } // 校验不过的原因原样显示(接口 400 的原文)
    const label = targets.find((t) => t.dimension === chosen)?.label ?? chosen;
    message.success(`已发起历史回补:${label} · ${from} → ${to},共 ${String(r.data.progressTotal ?? '?')} 天`);
    onStarted();
  }

  return (
    <Modal open title={`历史回补 · ${word.page}`} width={640} onCancel={onClose} destroyOnHidden
      okText="发起回补" okButtonProps={{ loading: submitting }} onOk={() => void submit()}>
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        <Text type="secondary">{BACKFILL_SCOPE_TEXT[kind]}</Text>
        {state.kind === 'error' && <Alert type="error" showIcon message="加载失败" description={state.reason} />}
        {data && targets.length === 0 && (
          <Alert type="info" showIcon message={`本租户现在没有能回补的${word.target}`}
            description={kind === 'CRYPTO'
              ? '只有已开通、并且已接入对账取数的链才能回补。'
              : '只有已接入对账、逐笔复核已实现、并且本租户用过的法币通道才能回补。'} />
        )}
        <div>
          <div style={{ marginBottom: 4 }}>回补对象({word.target})</div>
          <Select style={{ width: '100%' }} value={chosen} onChange={(v) => { setDimension(v); setError(null); }} disabled={targets.length === 0}
            placeholder={`选择${word.target}`} aria-label={`选择回补的${word.target}`}
            options={targets.map((t) => ({ value: t.dimension, label: t.label }))} />
        </div>
        <div>
          <div style={{ marginBottom: 4 }}>日期段(窗口日,含首尾;一次最多 {data?.maxDays ?? '—'} 天,只能选已经过去的日子)</div>
          <DatePicker.RangePicker style={{ width: '100%' }} value={range}
            disabledDate={(d) => d.isAfter(dayjs().startOf('day'), 'day') || d.isSame(dayjs(), 'day')}
            onChange={(v) => { setRange(v && v[0] && v[1] ? [v[0], v[1]] : null); setError(null); }} />
          {estimate && <Text type="secondary" style={{ fontSize: 12 }} data-backfill-estimate>{estimate}</Text>}
        </div>
        <Alert type="info" showIcon message="要多久" description={BACKFILL_PACE_NOTE} />
        {data && data.unsupported.length > 0 && (
          <Alert type="warning" showIcon message="这几项补不了(读的是当下,补不出过去的日子,所以不给回补)"
            description={(
              <ul style={{ margin: 0, paddingLeft: 20 }} data-backfill-unsupported>
                {data.unsupported.map((u) => <li key={u.code}>{u.label}({u.code}):{u.why}</li>)}
              </ul>
            )} />
        )}
        {error && <Alert type="error" showIcon message="没有发起" description={error} data-backfill-start-error />}
      </Space>
    </Modal>
  );
}

// ── 回补任务抽屉 ─────────────────────────────────────────────────────────────────

const DRAWER_EMPTY_TEXT = '本租户还没有发起过历史回补。在加密或法币渠道对账页点「历史回补」发起。';

function CancelButton({ job, onDone }: { job: BackfillJobView; onDone: () => void }) {
  const { message, modal } = App.useApp();
  if (!isBackfillActive(job.status)) {
    // 点不动的按钮要说得出为什么(admin-design「反馈」):Tooltip 包在可交互的外层上。
    return (
      <Tooltip title={`这个任务已是「${job.statusLabel}」,只有排队中 / 进行中的任务能取消`}>
        <span style={{ display: 'inline-block', cursor: 'not-allowed' }}><Button size="small" disabled>取消</Button></span>
      </Tooltip>
    );
  }
  const confirm = () => modal.confirm({
    title: `取消回补「${job.targetLabel} · ${job.fromDate} → ${job.toDate}」?`,
    content: `${job.progressDone > 0 ? `已跑完 ${job.progressDone} 天,这几天的结论保留;其余日期不再跑。` : '还没有跑完任何一天,取消后整段都不再跑。'}取消后可以重新发起(比如只补剩下的日期)。`,
    okText: '确认取消', okButtonProps: { danger: true }, cancelText: '不取消',
    onOk: async () => {
      const r = await postJson({ action: 'cancel', id: job.id });
      if (r.ok) message.success(`已取消回补:${job.targetLabel}(已跑完 ${String(r.data.progressDone ?? job.progressDone)} 天,结论保留)`);
      else message.error(r.error);
      onDone();
    },
  });
  return <Button size="small" danger onClick={confirm}>取消</Button>;
}

function BackfillJobsDrawer({ open, onClose, state, loading, reload }: {
  open: boolean; onClose: () => void; state: LoadState; loading: boolean; reload: () => Promise<void>;
}) {
  const jobs = state.kind === 'ready' ? state.data.jobs : [];
  // 每列写宽度、取自档位;说明列配 `ellipsis`(否则 antd 不走固定布局、列宽不作数);列对象逐个写字面量(列宽守卫按字面读)。
  const columns: ColumnsType<BackfillJobView> = [
    { title: '回补对象', dataIndex: 'targetLabel', width: COL_NAME, ellipsis: true },
    // 12px 等宽不折行:实测 1440 屏「2026-09-22 → 2026-09-24」13px 要 180 + 内边距 16 = 196,超出 190 档会折成两行;12px 166 + 16 = 182。
    { title: '日期段', key: 'range', width: COL.chain, render: (_: unknown, j) => <span style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{mono(`${j.fromDate} → ${j.toDate}`)}</span> },
    { title: '状态', dataIndex: 'status', width: COL.tag, render: (_: unknown, j) => <StatusTag status={reconBackfillStatusKey(j.status)} text={j.statusLabel} /> },
    { title: '进度', dataIndex: 'progressLabel', width: COL.shortId, render: (v: string) => <span style={{ whiteSpace: 'nowrap' }}>{v}</span> },
    {
      title: <Tooltip title="与该格上一轮结论相比,结论变了的格数(格 = 一个窗口日的一项核对)。展开行看是哪几格。"><span style={{ borderBottom: '1px dotted currentColor', cursor: 'help' }}>结论变了</span></Tooltip>,
      key: 'diff', width: COL.num, render: (_: unknown, j) => <BackfillDiffCell job={j} />,
    },
    { title: '说明', key: 'note', width: COL_TEXT, ellipsis: REASON_ELLIPSIS, render: (_: unknown, j) => <BackfillNoteCell job={j} /> },
    { title: '发起时刻', dataIndex: 'createdAt', width: COL.datetime, render: (v: string) => <TimeCell v={v} /> },
    { title: '操作', key: 'ops', width: COL.ops(1), fixed: 'right' as const, render: (_: unknown, j) => <CancelButton job={j} onDone={() => void reload()} /> },
  ];
  // 抽屉宽:列宽和 1288(含展开列 48)+ 抽屉内边距 48。1440 屏 94vw = 1354 → 表格可用 1306,不横滚;1350 屏可用 1221,按列宽和横滚
  // (admin-design「放不下就给横向滚动条」,不撤列);1920 屏封顶 1400。
  return (
    <Drawer open={open} onClose={onClose} title="回补任务" width="min(1400px, 94vw)" destroyOnHidden
      extra={<RefreshButton onClick={reload} loading={loading} />}>
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        <Text type="secondary">
          本租户最近 20 个历史回补任务(加密与法币都在这里)。{BACKFILL_PACE_NOTE}进度要等执行器推进,点右上角刷新看最新。
          失败的任务停在失败那天,之前跑完的日子结论保留,可以对剩下的日期重新发起。点行首「+」看失败原因全文与结论变了的是哪几格。
        </Text>
        {state.kind === 'error' && (
          <Alert type="error" showIcon message="加载失败" description={state.reason}
            action={<Button size="small" onClick={() => void reload()}>重试</Button>} />
        )}
        <AdminTable<BackfillJobView> ghost rowKey="id" loading={loading} dataSource={jobs} columns={columns}
          pagination={{ pageSize: 20, hideOnSinglePage: true, showSizeChanger: false }}
          expandable={{ columnWidth: COL.select, expandedRowRender: (j) => <BackfillJobDetail job={j} stateText={STATE_TEXT} /> }}
          locale={{ emptyText: <AdminEmpty text={DRAWER_EMPTY_TEXT} /> }}
          scroll={{ x: sumColumnWidths(columns, COL.select) }} />
      </Space>
    </Drawer>
  );
}
