'use client';
import { useEffect, useState } from 'react';
import {
  App, Button, Collapse, Descriptions, Divider, Drawer, Form, Input, Modal, Select,
  Space, Tag, Timeline, Tooltip, Typography, Upload, theme,
} from 'antd';
import { FileImageOutlined, FilePdfOutlined, UploadOutlined } from '@ant-design/icons';
import { AdminEmpty, StatusTag, fmtUsd, usdCell, useAdminTime, reconExceptionStatusKey, reconExceptionSeverityKey } from '@/components/admin';
import {
  KIND_REGISTRY, CLOSE_REASON_REGISTRY, closeReasonAppliesToKind, closeReasonEntryOf, reconDiffDecimalsOf, reconDiffView,
  type ReconCloseReasonCode,
} from '@/lib/reconExceptionSpec';
import {
  humanSnapshotEntries, isBaseUnitsKey, snapshotBaseUnitsText, snapshotFieldLabel, snapshotValueView, type SnapshotViewOpts,
} from '@/lib/reconSnapshotDisplay';
import type { ReconExceptionRow, ReconNoteRow, ReconOperatorOption } from './types';
// 置灰按钮的悬停说明组件与「不明来款处置」一组同住(T12a 起两处共用,不各写一份)。
import { DisabledWithReason, InflowDisposal } from './InflowDisposal';

/** 与 `src/lib/reconExceptionAttachments.ts` 的常量同值(前端只做先挡一遍的体验优化,
 *  以服务端为准,见 PRD §3.1)。 */
const ATTACHMENT_ACCEPT_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'];
const ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;
const ATTACHMENT_MAX_COUNT = 5;

/**
 * 人工配对(T34)前端侧的快照解析 —— 与服务层 `reconExceptionMatch.ts#parseTheirsLines`
 * 同一个判据(只认 T5 的挂账格式),这里只用来**决定按钮显不显示 / 候选怎么预选**,
 * 真正的校验以服务端为准(前端解析失败就不显示按钮,不会误放行)。
 */
interface TheirsLineLike { reference: string; lineId: string }
function parseTheirsLinesForUI(snapshot: unknown): TheirsLineLike[] | null {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
  const lines = (snapshot as Record<string, unknown>).lines;
  if (!Array.isArray(lines) || lines.length === 0) return null;
  const out: TheirsLineLike[] = [];
  for (const l of lines) {
    if (!l || typeof l !== 'object') return null;
    const lineId = (l as Record<string, unknown>).lineId;
    if (typeof lineId !== 'string' || !lineId) return null;
    const reference = (l as Record<string, unknown>).reference;
    out.push({ reference: typeof reference === 'string' ? reference : '', lineId });
  }
  return out;
}
interface StatementCandidatesLike { orderIds: string[]; unique: boolean; reason?: string }
function parseCandidatesForUI(snapshot: unknown): StatementCandidatesLike | null {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
  const c = (snapshot as Record<string, unknown>)._candidates;
  if (!c || typeof c !== 'object') return null;
  const orderIds = (c as Record<string, unknown>).orderIds;
  if (!Array.isArray(orderIds)) return null;
  return {
    orderIds: orderIds.filter((x): x is string => typeof x === 'string'),
    unique: Boolean((c as Record<string, unknown>).unique),
    reason: typeof (c as Record<string, unknown>).reason === 'string' ? (c as Record<string, unknown>).reason as string : undefined,
  };
}

function attachmentIcon(mimeType: string) {
  return mimeType === 'application/pdf' ? <FilePdfOutlined /> : <FileImageOutlined />;
}

function kb(bytes: number): string {
  return `${(bytes / 1024).toFixed(0)}KB`;
}

const { Text, Paragraph } = Typography;


/** 关联对象字段 → 中文名。这几个 id 目前**只展示、不跳转**——充值/提现列表页还不支持
 *  「按 id 定位到某一行」的深链(不在本单触碰面内,构造一个打不开的链接比不给链接更糟)。 */
const REF_FIELDS: Array<[keyof ReconExceptionRow, string]> = [
  ['orderId', '订单'], ['withdrawalId', '提现'], ['sweepId', '归集'],
  ['settlementLineId', '结算导入行'], ['journalEntryId', '账本凭证'], ['accountId', '账户'],
  ['chainRef', '链上引用'], ['windowDay', '窗口日'], ['playerId', '玩家'],
];

const SOURCE_LABEL: Record<string, string> = { SYSTEM: '系统', SUPPORT: '客服代建', MANUAL: '人工新建' };

/** 快照里单个字段值的渲染;形态判定在纯层 `reconSnapshotDisplay.ts`(标量逐字不变,见那里的口径)。
 *  对象数组用原生小表格而不是 antd `Table`:列随数据变,填不出档位列宽。
 *  `opts` 只在给运营看的那一层传(列名 / 键翻中文、是否翻「是 / 否」);技术详情里不传,原样显示。 */
function SnapshotValue({ value, opts }: { value: unknown; opts?: SnapshotViewOpts }) {
  const { token } = theme.useToken();
  const view = snapshotValueView(value, opts);
  const cell = { border: `1px solid ${token.colorBorderSecondary}`, padding: '2px 6px', textAlign: 'left' as const, verticalAlign: 'top' as const };
  switch (view.kind) {
    case 'text':
      return <>{view.text}</>;
    case 'list':
      return <>{view.items.map((s, i) => <div key={i}>{s}</div>)}</>;
    case 'fields':
      return <>{view.entries.map(([k, s]) => <div key={k}><Text type="secondary">{k}:</Text>{s}</div>)}</>;
    case 'json':
      return <pre style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-all', fontSize: token.fontSizeSM }}>{view.text}</pre>;
    case 'table':
      return (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ borderCollapse: 'collapse', fontSize: token.fontSizeSM }}>
            <thead>
              <tr>{view.columns.map((c) => <th key={c} style={{ ...cell, background: token.colorFillAlter, fontWeight: 500 }}>{c}</th>)}</tr>
            </thead>
            <tbody>
              {view.rows.map((r, i) => <tr key={i}>{r.map((s, j) => <td key={j} style={cell}>{s}</td>)}</tr>)}
            </tbody>
          </table>
        </div>
      );
  }
}

function snapshotEntries(snapshot: unknown): Array<[string, unknown]> {
  const raw = (snapshot && typeof snapshot === 'object' ? snapshot as Record<string, unknown> : {});
  // `_evidenceKey` 是内部保留键(见 reconExceptions.ts `withEvidenceKey`),不展示给运营。
  return Object.entries(raw).filter(([k]) => k !== '_evidenceKey');
}

/** 任一边带明细表格时两边各占整行(上下排),否则左右并排 —— 半栏宽塞表格会把时间戳逐字折行。 */
function snapshotHasTable(...snapshots: unknown[]): boolean {
  return snapshots.some((s) => snapshotEntries(s).some(([, v]) => snapshotValueView(v).kind === 'table'));
}

/** 技术详情那一层:键名原样、值原样(给技术排查用,T41 起折叠在抽屉底部)。 */
function snapshotBlock(label: string, snapshot: unknown, fullWidth: boolean) {
  const entries = snapshotEntries(snapshot);
  return (
    <div style={{ flex: fullWidth ? '1 1 100%' : 1, minWidth: 240 }}>
      <Text strong>{label}</Text>
      {entries.length === 0 ? (
        <div style={{ marginTop: 4 }}><Text type="secondary">(无记录)</Text></div>
      ) : (
        <Descriptions column={1} size="small" style={{ marginTop: 4 }} bordered>
          {entries.map(([k, v]) => (
            <Descriptions.Item key={k} label={k}><SnapshotValue value={v} /></Descriptions.Item>
          ))}
        </Descriptions>
      )}
    </div>
  );
}

const HUMAN_OPTS: SnapshotViewOpts = { labelOf: (k) => snapshotFieldLabel(k) ?? k, humanBool: true };
const DEPOSIT_STATUS_KEYS = new Set(['status', 'orderStatus']);

/** 链上金额换算用的代币信息:取单上链上事实(`theirsSnapshot.decimals` / `tokenSymbol`),取不到为 `null`。 */
interface SnapshotToken { decimals: number | null; symbol: string | null }

/** 给运营看的那一层的单个值:订单状态走状态词登记表(`DEPOSIT_*`,认不出原样)· 美元分换成 `$` 写法 ·
 *  链上最小单位按代币小数位换算(取不到原样 + 「(最小单位)」)· 其余走人话选项。 */
function HumanValue({ k, v, token }: { k: string; v: unknown; token: SnapshotToken }) {
  if (DEPOSIT_STATUS_KEYS.has(k) && typeof v === 'string') return <StatusTag status={`DEPOSIT_${v}`} fallback={v} />;
  const baseUnits = isBaseUnitsKey(k) ? snapshotBaseUnitsText(v, token.decimals, token.symbol) : null;
  if (baseUnits !== null) return <>{baseUnits}</>;
  if (/UsdCents$/.test(k) && (typeof v === 'string' || typeof v === 'number') && /^-?\d+$/.test(String(v))) return <>{fmtUsd(String(v))}</>;
  return <SnapshotValue value={v} opts={HUMAN_OPTS} />;
}

/** 两边证据(T41 第 7 条):只列有中文标签的字段;其余字段只在下方「技术详情」里原样列出。 */
function humanSnapshotBlock(label: string, snapshot: unknown, fullWidth: boolean, token: SnapshotToken) {
  const { entries, unlabeled } = humanSnapshotEntries(snapshot);
  return (
    <div style={{ flex: fullWidth ? '1 1 100%' : 1, minWidth: 240 }}>
      <Text strong>{label}</Text>
      {entries.length === 0 ? (
        <div style={{ marginTop: 4 }}><Text type="secondary">{unlabeled.length > 0 ? '(字段见下方「技术详情」)' : '(无记录)'}</Text></div>
      ) : (
        <Descriptions column={1} size="small" style={{ marginTop: 4 }} bordered>
          {entries.map((x) => (
            <Descriptions.Item key={x.key} label={x.label}><HumanValue k={x.key} v={x.value} token={token} /></Descriptions.Item>
          ))}
        </Descriptions>
      )}
      {entries.length > 0 && unlabeled.length > 0 ? (
        <Text type="secondary" style={{ fontSize: 12 }}>另有 {unlabeled.length} 项技术字段,见下方「技术详情」</Text>
      ) : null}
    </div>
  );
}

async function fetchJson(url: string, init?: RequestInit) {
  const res = await fetch(url, init);
  const json = await res.json();
  if (!json.ok) throw new Error(json.error || '操作失败');
  return json.data;
}

export function ExceptionDetailDrawer({ id, assignees, meActorId, onClose, onChanged }: {
  id: string;
  assignees: ReconOperatorOption[];
  meActorId: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { message } = App.useApp();
  const T = useAdminTime();
  const [loading, setLoading] = useState(true);
  const [exception, setException] = useState<ReconExceptionRow | null>(null);
  const [notes, setNotes] = useState<ReconNoteRow[]>([]);
  const [busy, setBusy] = useState(false);

  const [releaseOpen, setReleaseOpen] = useState(false);
  const [reopenOpen, setReopenOpen] = useState(false);
  const [reassignOpen, setReassignOpen] = useState(false);
  const [closeOpen, setCloseOpen] = useState(false);
  const [matchOpen, setMatchOpen] = useState(false);
  const [releaseForm] = Form.useForm<{ reason?: string }>();
  const [reopenForm] = Form.useForm<{ reason?: string }>();
  const [reassignForm] = Form.useForm<{ newAssigneeId?: string }>();
  const [closeForm] = Form.useForm<{ reason?: ReconCloseReasonCode; note?: string }>();
  const [matchForm] = Form.useForm<{ candidateOrderId?: string; manualOrderId?: string }>();
  const closeReason = Form.useWatch('reason', closeForm);

  const [commentBody, setCommentBody] = useState('');
  const [attachFiles, setAttachFiles] = useState<File[]>([]);

  async function load() {
    setLoading(true);
    try {
      const data = await fetchJson(`/api/admin/reconciliation/exceptions/${id}`);
      setException(data.exception);
      setNotes(data.notes);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [id]);

  /** `okMessage` 可以按接口返回决定(关单:进了复核与直接关掉说两句不同的话,T41 第 8 条)。 */
  async function runAction(url: string, body?: unknown, okMessage?: string | ((data: unknown) => string)) {
    setBusy(true);
    try {
      const data = await fetchJson(url, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
      message.success((typeof okMessage === 'function' ? okMessage(data) : okMessage) ?? '已处理');
      await load();
      onChanged();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(false);
    }
  }

  /** 评论 + 可选附件(T33 第②段):有附件走 multipart(同一请求、服务端同一事务写评论 + 附件 +
   *  上传审计),没有附件仍走 JSON,行为与之前一致。 */
  async function submitComment() {
    const body = commentBody.trim();
    if (!body) { message.warning('请填写评论内容'); return; }
    setBusy(true);
    try {
      if (attachFiles.length > 0) {
        const fd = new FormData();
        fd.append('body', body);
        attachFiles.forEach((f) => fd.append('file', f));
        await fetchJson(`/api/admin/reconciliation/exceptions/${id}/note`, { method: 'POST', body: fd });
      } else {
        await fetchJson(`/api/admin/reconciliation/exceptions/${id}/note`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ body }),
        });
      }
      setCommentBody('');
      setAttachFiles([]);
      message.success('已发表评论');
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '发表失败');
    } finally {
      setBusy(false);
    }
  }

  /**
   * 人工配对(T34):提交后按接口返回的「两边相等 / 部分匹配(+差额单号)」toast 一句,
   * 然后直接把「关闭差错单」弹窗的原因预填成「已人工配对」并打开 —— 复用既有关单弹窗的
   * 全部逻辑(含复核提示),不重造一套「配对后关单」的流程。
   */
  async function submitMatch() {
    const v = await matchForm.validateFields();
    const orderId = (v.manualOrderId?.trim() || v.candidateOrderId || '').trim();
    if (!orderId) { message.warning('请选择候选订单,或手填订单号'); return; }
    setBusy(true);
    try {
      const data = await fetchJson(`/api/admin/reconciliation/exceptions/${id}/match`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ orderId }),
      });
      message.success(data.equal
        ? '两边相等,配对成功'
        : `部分匹配,差额已另开差错单 #${String(data.diffExceptionId).slice(0, 10)}…`);
      setMatchOpen(false);
      matchForm.resetFields();
      await load();
      onChanged();
      closeForm.setFieldsValue({ reason: 'MANUALLY_MATCHED' });
      setCloseOpen(true);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '配对失败');
    } finally {
      setBusy(false);
    }
  }

  if (loading || !exception) {
    return (
      <Drawer open title="差错单详情" width={720} onClose={onClose} destroyOnHidden>
        <AdminEmpty text={loading ? '加载中…' : '没有找到这张单'} />
      </Drawer>
    );
  }

  const e = exception;
  const kindEntry = KIND_REGISTRY[e.kind as keyof typeof KIND_REGISTRY] as { label: string } | undefined;
  const canClaim = e.status === 'OPEN';
  const canRelease = e.status === 'CLAIMED';
  const canReassign = e.status === 'CLAIMED';
  const canReopen = e.status === 'CLOSED' || e.status === 'AUTO_CLEARED';
  const canClose = e.status === 'OPEN' || e.status === 'CLAIMED';
  // 人工配对(T34):适用「已人工配对」的细类 + 外部项是 T5 的挂账格式(theirsSnapshot.lines)
  // 才显示按钮——链上类差错单(D01/D02)不显示,等对应维度的采集卡再接(任务卡「明确不做」)。
  const theirsLinesForMatch = parseTheirsLinesForUI(e.theirsSnapshot);
  const evidenceFullWidth = snapshotHasTable(e.oursSnapshot, e.theirsSnapshot);
  // T41 第 2 条:差额换算只有 `reconDiffView` 一份(审批摘要、驳回弹窗同一个函数);主金额仍是 `diffUsdCents`。
  const diffView = reconDiffView({
    diffMinor: e.diffMinor, diffUsdCents: e.diffUsdCents, diffUnit: e.diffUnit,
    decimals: reconDiffDecimalsOf({ diffUnit: e.diffUnit, theirsSnapshot: e.theirsSnapshot }),
  });
  // 主金额:有美元就是美元(与列表「差额」列同一字段);没有美元但原币种换算得了(D01 代币差额单)→ 原币种当主金额,副注写「未折美元」。
  const diffMainIsOriginal = diffView.usd === null && diffView.original !== null;
  const diffSecondary = diffMainIsOriginal ? '未折美元' : diffView.usd === null ? diffView.text : diffView.original ? `原币种 ${diffView.original}` : null;
  const candidatesForMatch = parseCandidatesForUI(e.theirsSnapshot);
  // 两边证据里的链上最小单位金额:小数位与代币都取单上链上事实(与差额原币种同一来源),`diffUnit: null` = 不走法币分支。
  const theirsSymbol = e.theirsSnapshot && typeof e.theirsSnapshot === 'object' ? (e.theirsSnapshot as Record<string, unknown>).tokenSymbol : null;
  const snapshotToken: SnapshotToken = {
    decimals: reconDiffDecimalsOf({ diffUnit: null, theirsSnapshot: e.theirsSnapshot }),
    symbol: typeof theirsSymbol === 'string' ? theirsSymbol : null,
  };
  const canManualMatch = canClose && closeReasonAppliesToKind('MANUALLY_MATCHED', e.kind) && theirsLinesForMatch !== null;
  // 点不动的按钮必须说得出为什么(admin-design.md「反馈」节)——每个按钮各写各的理由,
  // 不能只说「当前状态不允许」;那句话运营自己也看得见状态,等于没说。
  const disabledReason = {
    claim: e.status === 'CLAIMED' ? '已经有人认领了' : e.status === 'PENDING_REVIEW' ? '已提交复核,不能再认领' : '这张单已经结束(已关闭 / 已自愈)',
    release: e.status === 'OPEN' ? '还没有人认领,不需要放弃' : e.status === 'PENDING_REVIEW' ? '已提交复核,复核结果出来前不能放弃认领' : '这张单已经结束(已关闭 / 已自愈)',
    reassign: e.status === 'OPEN' ? '还没有人认领,先认领才能转派' : e.status === 'PENDING_REVIEW' ? '已提交复核,复核结果出来前不能转派' : '这张单已经结束(已关闭 / 已自愈)',
    reopen: e.status === 'PENDING_REVIEW' ? '正在复核中,不是已关闭 / 已自愈,不能重开' : '这张单还没有关闭,不需要重开',
    close: e.status === 'PENDING_REVIEW' ? '已提交复核,等待审批结果,不能再次关闭' : '这张单已经结束(已关闭 / 已自愈)',
  } as const;

  const availableCloseReasons = (Object.keys(CLOSE_REASON_REGISTRY) as ReconCloseReasonCode[]).filter((code) => {
    const reg = closeReasonEntryOf(code);
    if (!reg.closesException) return false;
    if (!closeReasonAppliesToKind(code, e.kind)) return false;
    const diffZero = e.diffMinor === null || e.diffMinor === '0';
    if (reg.requiresZeroDiff && !diffZero) return false;
    if (reg.writesUnrecovered && diffZero) return false;
    return true;
  });
  const selectedReasonEntry = closeReason ? closeReasonEntryOf(closeReason) : undefined;

  const assigneeLabel = (aid: string | null) => {
    if (!aid) return '—';
    if (aid === meActorId) return '本人';
    return assignees.find((a) => a.id === aid)?.label ?? aid;
  };

  return (
    <Drawer
      open title={`差错单 · ${e.id.slice(0, 10)}…`} width={780} onClose={onClose} destroyOnHidden
      extra={
        <Space>
          <StatusTag status={reconExceptionSeverityKey(e.severity)} />
          {e.parkedSince ? <StatusTag status="RECON_EXC_PARKED" /> : null}
          <StatusTag status={reconExceptionStatusKey(e.status)} />
        </Space>
      }
    >
      <Descriptions column={2} size="small" bordered>
        <Descriptions.Item label="维度">{e.dimension}</Descriptions.Item>
        <Descriptions.Item label="细类">{kindEntry?.label ?? e.kind}</Descriptions.Item>
        <Descriptions.Item label="来源">{SOURCE_LABEL[e.source] ?? e.source}</Descriptions.Item>
        <Descriptions.Item label="认领人">{assigneeLabel(e.assigneeId)}</Descriptions.Item>
        <Descriptions.Item label="首次发现">{T.dateTime(e.firstSeenAt)}</Descriptions.Item>
        <Descriptions.Item label="最近一次">{T.dateTime(e.lastSeenAt)}（第 {e.seenCount} 次）</Descriptions.Item>
        <Descriptions.Item label="处理期限">{T.dateTime(e.dueAt)}</Descriptions.Item>
        <Descriptions.Item label="出现次数">{e.seenCount}</Descriptions.Item>
      </Descriptions>

      <Divider orientation="left" plain>差额</Divider>
      <Paragraph>
        {diffMainIsOriginal ? <Text>{diffView.original}</Text> : usdCell(e.diffUsdCents)}
        <Text type="secondary" style={{ marginLeft: 8 }}>
          {diffSecondary ? `${diffSecondary} · ` : ''}正 = 平台多出,负 = 平台损失
        </Text>
      </Paragraph>
      {e.unrecoveredUsdCents !== null ? (
        <Paragraph type="danger">已按「确认不追回」记为不追回:{usdCell(e.unrecoveredUsdCents)}</Paragraph>
      ) : null}

      <Divider orientation="left" plain>两边证据</Divider>
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
        {humanSnapshotBlock('我方记录', e.oursSnapshot, evidenceFullWidth, snapshotToken)}
        {humanSnapshotBlock('对方记录(流水 / 链上 / 通道)', e.theirsSnapshot, evidenceFullWidth, snapshotToken)}
      </div>
      {/* 原始快照(内部字段名原样)只给技术排查用,默认折叠(T41 第 7 条)。 */}
      <Collapse
        size="small" ghost style={{ marginTop: 8 }}
        items={[{
          key: 'tech', label: <Text type="secondary">技术详情(给技术排查用)</Text>,
          children: (
            <Space direction="vertical" size={8} style={{ width: '100%' }}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                原始差额:{e.diffMinor ?? 'null'} {e.diffUnit ?? ''}(最小单位)· 美元分:{e.diffUsdCents ?? 'null'}
              </Text>
              <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                {snapshotBlock('oursSnapshot', e.oursSnapshot, evidenceFullWidth)}
                {snapshotBlock('theirsSnapshot', e.theirsSnapshot, evidenceFullWidth)}
              </div>
            </Space>
          ),
        }]}
      />

      <Divider orientation="left" plain>关联对象</Divider>
      <Descriptions column={1} size="small" bordered>
        {REF_FIELDS.filter(([k]) => e[k]).map(([k, label]) => (
          <Descriptions.Item key={String(k)} label={label}>
            <Text copyable style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12 }}>{String(e[k])}</Text>
          </Descriptions.Item>
        ))}
        {REF_FIELDS.every(([k]) => !e[k]) ? <Descriptions.Item label="—">这张单没有关联对象</Descriptions.Item> : null}
      </Descriptions>

      <Divider orientation="left" plain>处置</Divider>
      <Space wrap style={{ marginBottom: 16 }}>
        {canClaim ? (
          <Button loading={busy} onClick={() => runAction(`/api/admin/reconciliation/exceptions/${id}/claim`, undefined, '已认领')}>认领</Button>
        ) : (
          <DisabledWithReason reason={disabledReason.claim}>
            <Button disabled style={{ pointerEvents: 'none' }}>认领</Button>
          </DisabledWithReason>
        )}
        {canRelease ? (
          <Button onClick={() => setReleaseOpen(true)}>放弃认领</Button>
        ) : (
          <DisabledWithReason reason={disabledReason.release}>
            <Button disabled style={{ pointerEvents: 'none' }}>放弃认领</Button>
          </DisabledWithReason>
        )}
        {canReassign ? (
          <Button onClick={() => setReassignOpen(true)}>转派</Button>
        ) : (
          <DisabledWithReason reason={disabledReason.reassign}>
            <Button disabled style={{ pointerEvents: 'none' }}>转派</Button>
          </DisabledWithReason>
        )}
        {canReopen ? (
          <Button onClick={() => setReopenOpen(true)}>重开</Button>
        ) : (
          <DisabledWithReason reason={disabledReason.reopen}>
            <Button disabled style={{ pointerEvents: 'none' }}>重开</Button>
          </DisabledWithReason>
        )}
        {canClose ? (
          <Button type="primary" onClick={() => setCloseOpen(true)}>关闭</Button>
        ) : (
          <DisabledWithReason reason={disabledReason.close}>
            <Button type="primary" disabled style={{ pointerEvents: 'none' }}>关闭</Button>
          </DisabledWithReason>
        )}
        {canManualMatch ? (
          <Button
            onClick={() => {
              matchForm.resetFields();
              if (candidatesForMatch?.unique && candidatesForMatch.orderIds[0]) {
                matchForm.setFieldsValue({ candidateOrderId: candidatesForMatch.orderIds[0] });
              }
              setMatchOpen(true);
            }}
          >
            人工配对
          </Button>
        ) : null}
        {/* 不明来款单在下面「不明来款处置」里直接认领给玩家(金额取自链上快照),不再引去人工入账页手填(T12a)。 */}
        {e.kind !== 'unidentified_inflow' ? (
          <Tooltip title="去人工入账页手动确认到账,回来后再选择关闭原因">
            <Button type="link" href="/admin/deposits" target="_blank">去人工入账</Button>
          </Tooltip>
        ) : null}
        <Tooltip title="去充值订单页对该笔做冲正,回来后再选择关闭原因">
          <Button type="link" href="/admin/deposits" target="_blank">去冲正</Button>
        </Tooltip>
      </Space>

      {e.kind === 'unidentified_inflow' ? (
        <InflowDisposal exception={e} onChanged={async () => { await load(); onChanged(); }} />
      ) : null}

      <Divider orientation="left" plain>时间线</Divider>
      {notes.length === 0 ? <AdminEmpty text="还没有记录" /> : (
        <Timeline
          items={notes.map((n) => ({
            color: n.kind === 'system_event' ? 'gray' : 'blue',
            children: (
              <div>
                <Text type="secondary" style={{ fontSize: 12 }}>{T.dateTime(n.createdAt)} · {n.authorId ? assigneeLabel(n.authorId) : '系统'}</Text>
                <div>{n.body}</div>
                {n.attachments.length > 0 ? (
                  <Space wrap style={{ marginTop: 4 }}>
                    {n.attachments.map((a) => (
                      <a
                        key={a.id}
                        href={`/api/admin/reconciliation/exceptions/${id}/attachments/${a.id}`}
                        target="_blank" rel="noreferrer"
                      >
                        <Tag icon={attachmentIcon(a.mimeType)}>{a.fileName}({kb(a.sizeBytes)})</Tag>
                      </a>
                    ))}
                  </Space>
                ) : null}
              </div>
            ),
          }))}
        />
      )}

      <Divider orientation="left" plain>添加评论</Divider>
      <Input.TextArea rows={3} value={commentBody} onChange={(ev) => setCommentBody(ev.target.value)} placeholder="记录排查进展…" maxLength={2000} showCount />
      <div style={{ marginTop: 8 }}>
        <Upload
          accept={ATTACHMENT_ACCEPT_TYPES.join(',')}
          multiple
          showUploadList={false}
          beforeUpload={(file) => {
            if (!ATTACHMENT_ACCEPT_TYPES.includes(file.type)) {
              message.error(`「${file.name}」不是支持的格式(仅 PNG / JPEG / WebP / PDF)`);
              return Upload.LIST_IGNORE;
            }
            if (file.size > ATTACHMENT_MAX_BYTES) {
              message.error(`「${file.name}」超过 5MB 限制`);
              return Upload.LIST_IGNORE;
            }
            if (attachFiles.length >= ATTACHMENT_MAX_COUNT) {
              message.error(`一条评论最多附带 ${ATTACHMENT_MAX_COUNT} 个附件`);
              return Upload.LIST_IGNORE;
            }
            setAttachFiles((fs) => [...fs, file]);
            return false;
          }}
        >
          <Button icon={<UploadOutlined />}>添加附件</Button>
        </Upload>
        {attachFiles.length > 0 ? (
          <Space wrap style={{ marginTop: 8 }}>
            {attachFiles.map((f, i) => (
              <Tag
                key={`${f.name}-${i}`} icon={attachmentIcon(f.type)} closable
                onClose={() => setAttachFiles((fs) => fs.filter((_, idx) => idx !== i))}
              >
                {f.name}({kb(f.size)})
              </Tag>
            ))}
          </Space>
        ) : null}
      </div>
      <Space style={{ marginTop: 8 }}>
        <Button type="primary" loading={busy} onClick={submitComment}>发表</Button>
      </Space>

      <ReleaseModal open={releaseOpen} onCancel={() => setReleaseOpen(false)} form={releaseForm}
        onOk={async (reason) => { setReleaseOpen(false); await runAction(`/api/admin/reconciliation/exceptions/${id}/release`, { reason }, '已放弃认领'); }} />
      <ReopenModal open={reopenOpen} onCancel={() => setReopenOpen(false)} form={reopenForm}
        onOk={async (reason) => { setReopenOpen(false); await runAction(`/api/admin/reconciliation/exceptions/${id}/reopen`, { reason }, '已重开'); }} />

      <Modal
        title="转派" open={reassignOpen} onCancel={() => setReassignOpen(false)} destroyOnHidden
        onOk={async () => {
          const v = await reassignForm.validateFields();
          setReassignOpen(false);
          await runAction(`/api/admin/reconciliation/exceptions/${id}/reassign`, { newAssigneeId: v.newAssigneeId }, '已转派');
        }}
      >
        <Form form={reassignForm} layout="vertical" preserve={false}>
          <Form.Item name="newAssigneeId" label="转派给" rules={[{ required: true, message: '请选择转派对象' }]}>
            <Select options={assignees.map((a) => ({ value: a.id, label: a.label }))} placeholder="选择运营" showSearch optionFilterProp="label" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="关闭差错单" open={closeOpen} onCancel={() => setCloseOpen(false)} destroyOnHidden width={520}
        okButtonProps={{ disabled: !closeReason }}
        onOk={async () => {
          const v = await closeForm.validateFields();
          setCloseOpen(false); closeForm.resetFields();
          // T41 第 8 条:进了复核(接口回 `pending: true`)说「已提交复核」;一人直接关掉的才说「已关闭」。
          await runAction(`/api/admin/reconciliation/exceptions/${id}/close`, { reason: v.reason, note: v.note },
            (d) => ((d as { pending?: boolean } | null)?.pending ? '已提交复核,等待第二人批准' : '已关闭'));
        }}
      >
        <Form form={closeForm} layout="vertical" preserve={false}>
          <Form.Item name="reason" label="关闭原因" rules={[{ required: true, message: '请选择关闭原因' }]}>
            <Select
              placeholder="选择该细类适用的关闭原因"
              options={availableCloseReasons.map((code) => ({ value: code, label: CLOSE_REASON_REGISTRY[code].label }))}
            />
          </Form.Item>
          {selectedReasonEntry?.evidenceType === 'evidence' ? (
            <Paragraph type="secondary">系统会核实{selectedReasonEntry.label}对应的凭据是否成立,不成立会拒绝关闭。</Paragraph>
          ) : null}
          {closeReason === 'CONFIRMED_UNRECOVERABLE' ? (
            <Paragraph type="danger">
              将按单上差额 {usdCell(e.diffUsdCents)} 记为不追回,不能改。
            </Paragraph>
          ) : null}
          <Form.Item name="note" label="关闭说明" rules={[{ required: true, whitespace: true, message: '请填写关闭说明' }]}>
            <Input.TextArea rows={3} maxLength={500} showCount />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="人工配对" open={matchOpen} onCancel={() => setMatchOpen(false)} destroyOnHidden width={520}
        confirmLoading={busy} onOk={submitMatch}
      >
        <Form form={matchForm} layout="vertical" preserve={false}>
          <Paragraph type="secondary">
            外部项:{theirsLinesForMatch?.map((l) => l.reference || l.lineId).join('、') || '—'}
          </Paragraph>
          {candidatesForMatch && candidatesForMatch.orderIds.length > 0 ? (
            <Form.Item name="candidateOrderId" label={candidatesForMatch.unique ? '候选订单(系统建议)' : '候选订单'}>
              <Select
                allowClear placeholder="选择候选订单"
                options={candidatesForMatch.orderIds.map((oid) => ({
                  value: oid,
                  label: candidatesForMatch.unique ? `${oid}(系统建议)` : oid,
                }))}
              />
            </Form.Item>
          ) : (
            <Paragraph type="secondary">{candidatesForMatch?.reason ?? '没有系统建议的候选订单,请手填订单号。'}</Paragraph>
          )}
          <Form.Item name="manualOrderId" label="或手填订单号">
            <Input placeholder="订单必须已入账(CREDITED)且属于本租户" />
          </Form.Item>
          <Paragraph type="secondary">
            我方 = 订单已入账美元分;对方 = 外部项金额合计换算。两边相等只登记配对;不等会同时另开一张差额单,原单仍可用「已人工配对」关闭。配对不写分录、不改余额、不改订单。
          </Paragraph>
        </Form>
      </Modal>
    </Drawer>
  );
}

function ReleaseModal({ open, onCancel, onOk, form }: {
  open: boolean; onCancel: () => void; onOk: (reason: string) => void; form: ReturnType<typeof Form.useForm<{ reason?: string }>>[0];
}) {
  return (
    <Modal title="放弃认领" open={open} onCancel={onCancel} destroyOnHidden
      onOk={async () => { const v = await form.validateFields(); onOk(v.reason!); }}>
      <Form form={form} layout="vertical" preserve={false}>
        <Form.Item name="reason" label="放弃认领原因" rules={[{ required: true, whitespace: true, message: '请填写原因' }]}>
          <Input.TextArea rows={3} maxLength={200} showCount />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function ReopenModal({ open, onCancel, onOk, form }: {
  open: boolean; onCancel: () => void; onOk: (reason: string) => void; form: ReturnType<typeof Form.useForm<{ reason?: string }>>[0];
}) {
  return (
    <Modal title="重开差错单" open={open} onCancel={onCancel} destroyOnHidden
      onOk={async () => { const v = await form.validateFields(); onOk(v.reason!); }}>
      <Form form={form} layout="vertical" preserve={false}>
        <Form.Item name="reason" label="重开原因" rules={[{ required: true, whitespace: true, message: '请填写原因' }]}>
          <Input.TextArea rows={3} maxLength={200} showCount />
        </Form.Item>
      </Form>
    </Modal>
  );
}
