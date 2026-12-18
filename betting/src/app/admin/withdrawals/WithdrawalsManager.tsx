'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useIsomorphicLayoutEffect } from '@/components/admin/isomorphicLayoutEffect';
import {
  Alert, App, Button, Checkbox, Descriptions, Drawer, Form, Input, Modal, Popconfirm, Radio, Segmented, Space, Tag, Tooltip, Typography,
  type FormRule,
} from 'antd';
import { ProTable, ProFormDateRangePicker, ProFormText, type ProColumns, type ActionType } from '@ant-design/pro-components';
import { queryDateRange, queryText } from '@/lib/adminQuerySpec';
import { useServerPage, serverPagination, applyPageParams, pageBeyondEnd } from '@/components/admin';
import { AdminEmpty, AdminPageHeader, AdminQueryFilter, ReasonConfirmModal, StatusTag, useAdminTime } from '@/components/admin';
import { TenantDateTimePicker } from '@/components/admin/TenantDateTimePicker';
import { isValidTxHash, TX_HASH_SHAPE } from '@/lib/fundsMath';
import type { ManualPayoutProof } from '@/lib/payoutDisputeSpec';
import { riskTypeLabel, riskReasonTypeCodes, SPLIT_WITHDRAWAL_FLAG } from '@/lib/riskTypeLabels';

const { Title, Text } = Typography;
const { TextArea } = Input;

interface Withdrawal {
  id: string;
  email: string;
  valueBand?: string; // 画像价值档:纯参考展示,不参与审核判定(强审联动是风险档的职责)
  currency: string;
  amount: string;
  status: string;
  riskReview?: boolean;
  /** 「风控」列画哪一档(口径在读侧 `withdrawalRiskMark`,页面只按结果画):待审 / 曾标记 / 从未标记。 */
  riskMark?: 'review' | 'flagged' | 'none';
  /** 顶着风控放行这笔的人(放行时写入);没放行过为 null。 */
  riskClearedBy?: string | null;
  /** 这一档的一句话处置说明:「请核实后再放行」/「由 X 放行」/「未放行」。 */
  riskNote?: string;
  /** 已有人提交了放行申请、正在等审批。为 true 时禁用「通过」——
   *  否则第二个人会白点一次,而且撞唯一约束的报错看起来像系统故障。 */
  inApproval?: boolean;
  riskType?: string | null;
  riskSeverity?: string | null;
  // on-chain payout
  network?: string | null;
  networkLabel?: string | null;
  /** 链族(EVM / TRON)。回填哈希的表单据它判形状 —— 两条链的哈希长得不一样。 */
  networkFamily?: 'EVM' | 'TRON' | null;
  token?: string | null;
  netUsd?: string | null;
  toAddress?: string | null;
  addressUrl?: string | null;
  txHash?: string | null;
  txUrl?: string | null;
  payoutStatus?: string;
  payoutError?: string | null;
  /** 广播前失败链路(PRD payout-reliability):原因 + 次数 + 下次自动重试时刻。 */
  payoutFailNote?: string | null;
  payoutAttempts?: number;
  payoutRetryAt?: string | null;
  /** SENT 单的诊断留痕(出款监听写的)—— 停在「确认中」时这句就是原因。 */
  payoutCheckNote?: string | null;
  rejectReason?: string | null;
  /** 存疑单:占用着同一条转账的那一笔提现(可能为 null —— 占用方找不到时也会判存疑)。 */
  disputedWith?: string | null;
  /** 存疑单结案后,原来挂错的那条哈希挪到这里(txHash 换成真实付款或清空)。 */
  disputedTxHash?: string | null;
  disputedTxUrl?: string | null;
  /** 「标记已付」的付款证明,读侧原样透传 —— 形状用 `readManualPayout` 逐字段读,不在类型上假设。 */
  manualPayout?: Record<string, unknown> | null;
  /** 这笔提现命中的**全部**复核原因(`riskType` 只是最近写的那一个)。 */
  reviewReasons?: Array<{ type: string; severity: string; ruleName: string | null; note: string | null }>;
  createdAt: string;
}

// 复核原因的中文名只有一份:纯层登记表 `@/lib/riskTypeLabels`(2026-09-18 T09)。这里原来有
// 一份 `RISK_TYPE_LABEL` 副本,与 `risk.ts` 那份各加各的,漂过一次(`pass_through` /
// `risk_eval_error` 显示成英文标识符)。`test/riskTypeLabels.test.ts` 钉着「不许再有第二份」。
/**
 * 这笔提现为什么被风控标记:**全部**原因。存量单只有单值,那时回落到它。
 * **口径只有这一份** —— 列表悬停与详情抽屉都调它(2026-09-18 T05:抽屉原来只读单值 `riskType`,
 * 一笔同时命中大额与活动稽核的单子,抽屉里只看得到后写的那一个)。
 * 处置说明(「请核实后再放行」/「由 X 放行」)不在这里拼,各落点按自己那一档接在后面。
 */
function riskReasonText(w: { riskType?: string | null; reviewReasons?: Array<{ type: string; ruleName: string | null; note: string | null }> }): string {
  const rows = w.reviewReasons ?? [];
  if (rows.length > 0) {
    return rows.map((r) => {
      const label = riskTypeLabel(r.type);
      return r.ruleName ? `${label}:${r.ruleName}` : label;
    }).join(' · ');
  }
  return w.riskType ? riskTypeLabel(w.riskType) : '未注明原因';
}

const PAYOUT_LABEL: Record<string, { label: string; color?: string }> = {
  QUEUED: { label: '待打款', color: 'gold' },
  SENT: { label: '确认中', color: 'processing' },
  CONFIRMED: { label: '已到账', color: 'green' },
  FAILED: { label: '已退回', color: 'red' },
  // 重试耗尽,待运营处理(钱未动、未退款)—— 与 FAILED(已退款)是两回事。
  STALLED: { label: '打款失败·待处理', color: 'red' },
  // 记录的那条转账已经确认了另一笔提现:钱付没付说不清,必须有人核实(PRD 2026-09-11 payout-disputed)。
  DISPUTED: { label: '打款存疑·待核实', color: 'volcano' },
};
const shortAddr = (s?: string | null) => (s ? (s.length > 16 ? `${s.slice(0, 8)}…${s.slice(-6)}` : s) : '—');

// ── 人工标记已付 ───────────────────────────────────────────────────────────────
// 「标记已付」不走审批、账本不动、标错由玩家承担,控制只剩留痕 —— 所以这张单要常驻显示
// 「人工标记已付」。它**替换**「已到账」那个标签,不是再加一个:一格里元素的数量不许随数据变
// (admin-design.md「一格里元素的数量」那条)。

interface ManualPayout {
  method: 'onchain' | 'offchain';
  verified: 'onchain' | 'offchain';
  txHash: string | null;
  ref: string | null;
  paidAt: string | null;
  payer: string | null;
  note: string | null;
  by: string | null;
  at: string | null;
}
const MANUAL_PAID_TAG = { label: '人工标记已付', color: 'orange' };
const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
/** 逐字段读证明。读不出方式时按链下处理 —— 那一档显示「链下未核对」,宁可说少也不冒认「已核对」。 */
const readManualPayout = (m: Record<string, unknown> | null | undefined): ManualPayout | null => (m ? {
  method: m.method === 'onchain' ? 'onchain' : 'offchain',
  verified: m.verified === 'onchain' ? 'onchain' : 'offchain',
  txHash: str(m.txHash), ref: str(m.ref), paidAt: str(m.paidAt), payer: str(m.payer),
  note: str(m.note), by: str(m.by), at: str(m.at),
} : null);
/** 只有已到账的单子才认这份证明(别的状态上出现它是数据异常,按原状态显示)。 */
const manualOf = (w: Withdrawal) => (w.payoutStatus === 'CONFIRMED' ? readManualPayout(w.manualPayout) : null);
/** 打款标签:状态列与详情抽屉共用,两处的「人工标记已付」必须长得一样。 */
const payoutTagOf = (w: Withdrawal): { label: string; color?: string } | null => (manualOf(w)
  ? MANUAL_PAID_TAG
  : (w.payoutStatus && w.payoutStatus !== 'NONE' ? PAYOUT_LABEL[w.payoutStatus] ?? null : null));
const shortHash = (h: string | null) => (h ? (h.length > 20 ? `${h.slice(0, 10)}…${h.slice(-6)}` : h) : '—');
/** 证明摘要(悬停用)。时间由调用方按租户时区格式化后传进来。 */
const manualPayoutSummary = (m: ManualPayout, fmt: (v: string | null) => string) => [
  m.method === 'offchain'
    ? `链下付款 · 凭证 ${m.ref ?? '—'} · 付款方 ${m.payer ?? '—'} · 付款时间 ${fmt(m.paidAt)}`
    : `链上转账 ${shortHash(m.txHash)}`,
  m.verified === 'onchain' ? '链上已核对' : '链下未核对',
  m.note ? `说明:${m.note}` : null,
  `${m.by ?? '—'} 于 ${fmt(m.at)} 标记`,
].filter(Boolean).join(' · ');

// ── 存疑单「核实处理」弹窗 ─────────────────────────────────────────────────────
type DisputeMode = 'refund' | 'confirm' | 'markPaid';
const DISPUTE_MODES: { label: string; value: DisputeMode }[] = [
  { label: '核实并退回', value: 'refund' },
  { label: '核实已打款', value: 'confirm' },
  { label: '标记已付', value: 'markPaid' },
];
const DISPUTE_OK_TEXT: Record<DisputeMode, string> = { refund: '核实并退回', confirm: '核实已打款', markPaid: '确认标记已付' };
interface RefundValues { reason: string; attest?: boolean }
interface ConfirmValues { txHash: string; reason: string }
/** 付款时间已是 **UTC 时刻的 ISO 串**,由 `TenantDateTimePicker` 按租户时区换好(T26);提交时原样交给接口。 */
interface MarkPaidValues {
  method: 'onchain' | 'offchain'; txHash?: string; ref?: string; paidAt?: string; payer?: string; note: string;
}
// 服务端同样校验非空(含纯空白);前端这条只是提前告诉运营,不是唯一的闸。
const REASON_RULES: FormRule[] = [{ required: true, whitespace: true, message: '请填写原因 —— 它会进审计,是事后追责唯一能问的依据' }];
/** 交易哈希前置校验:形状按这一单的链族判,与服务端共用 `isValidTxHash`(同「回填打款哈希」弹窗)。 */
const txHashRules = (family?: 'EVM' | 'TRON' | null): FormRule[] => [
  { required: true, message: '请填写交易哈希' },
  {
    validator: (_, v: string) => (!v || isValidTxHash(v, family ?? null)
      ? Promise.resolve()
      : Promise.reject(new Error(family ? `格式不对 —— 需要${TX_HASH_SHAPE[family].hint}` : 'txHash 格式不正确'))),
  },
];

type StatusFilter = 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'CANCELLED' | 'ALL';
const STATUS_OPTIONS: { label: string; value: StatusFilter }[] = [
  { label: '待审核', value: 'PENDING' },
  { label: '打款中', value: 'PROCESSING' },
  { label: '已完成', value: 'COMPLETED' },
  { label: '已取消/退回', value: 'CANCELLED' },
  { label: '全部', value: 'ALL' },
];

export function WithdrawalsManager({ initialRows, initialTotal, initialId }: {
  /** **首屏提现单(默认 PENDING),服务端直出**(2026-08-27)。 */
  initialRows?: Withdrawal[];
  /** 首屏的**全集**条数(2026-08-30)—— 不带它分页器一开始只显示一页。 */
  initialTotal?: number;
  /** 地址栏 `?id=` 里的单号(2026-09-11)。风控页「去处理提现」带着它跳过来。 */
  initialId?: string;
}) {
  const T = useAdminTime();
  const { message } = App.useApp();
  const [rows, setRows] = useState<Withdrawal[]>(initialRows ?? []);
  const { state: page, setState: setPage } = useServerPage({ total: initialTotal ?? 0 });
  const [status, setStatus] = useState<StatusFilter>('PENDING');
  const [userQ, setUserQ] = useState('');
  // 初值来自地址栏的 `?id=`(风控页跳过来时带着)。**必须显示在单号框里** ——
  // 不显示的话,运营看到的是一个「只有一条」的待审列表,而他不知道自己在筛。
  const [idQ, setIdQ] = useState(initialId ?? '');
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const proRef = useRef<ActionType>(null);

  const [rejectRow, setRejectRow] = useState<Withdrawal | null>(null);
  const [rejectSubmitting, setRejectSubmitting] = useState(false);
  const [rejectForm] = Form.useForm<{ reason?: string }>();

  // 详情抽屉:承接从列表撤下来的两项(价值档、打款哈希)与全量单号/地址。
  // **撤列必须有落点** —— 没有这个抽屉,撤列就是丢信息。
  const [detailRow, setDetailRow] = useState<Withdrawal | null>(null);

  const [sendRow, setSendRow] = useState<Withdrawal | null>(null);

  // 「标记打款失败 / 退回余额」两颗按钮共用这一个弹窗(同一个 payout-fail 动作);

  // `kind` 只决定回显那句话 —— QUEUED 是「还没广播」,STALLED 是「重试耗尽、钱未上链」。

  const [failRow, setFailRow] = useState<{ row: Withdrawal; kind: 'queued' | 'stalled' } | null>(null);
  const [sendSubmitting, setSendSubmitting] = useState(false);
  const [sendForm] = Form.useForm<{ txHash: string }>();

  /**
   * 两个弹窗的回填**都不能写在按钮的 onClick 里**(2026-09-09,T99-2):那一刻弹窗里的
   * `<Form>` 还没挂(两个 Modal 都是 `destroyOnHidden`),控制台会各留一条
   * 「Instance created by `useForm` is not connected to any Form element」。
   *
   * 这两处回填的都是**空值**,所以本来就不丢数据(实测:敲字 → 取消 → 重开,字段是空的,
   * 销毁 + `preserve={false}` 已经保证了)。修的是**噪音** —— 一条常驻报错会把这一页上
   * 别人的真报错埋掉,而「后台页零 console 报错」是本仓库的收尾判据之一。
   * 清空这件事仍然显式写着,不靠「反正会销毁」这个隐含前提。
   * 口径见 `.claude/rules/admin-design.md`「配置页表单的回填时机」。
   *
   * ⚠️ **两个弹窗各写一条 effect,别合并成一条** —— 合并的话删掉其中一个弹窗的回填
   * 仍然跑得过,而那正是「有一处漏了」的形态(纪律 ②⁷)。
   */
  useIsomorphicLayoutEffect(() => {
    if (!rejectRow) return;
    rejectForm.setFieldsValue({ reason: '' });
  }, [rejectRow, rejectForm]);

  useIsomorphicLayoutEffect(() => {
    if (!sendRow) return;
    sendForm.setFieldsValue({ txHash: '' });
  }, [sendRow, sendForm]);

  // 存疑单「核实处理」:一个弹窗、三种处置、三份表单。三份表单在弹窗打开期间**都挂着**,
  // 只按所选处置显示其一 —— 这样切来切去各自保留已填的内容,下面两条 effect 回填时也不会
  // 碰到一个没挂的表单(那正是「useForm 未连接」那条报错的来源)。
  const [disputeRow, setDisputeRow] = useState<Withdrawal | null>(null);
  const [disputeMode, setDisputeMode] = useState<DisputeMode>('refund');
  const [disputeSubmitting, setDisputeSubmitting] = useState(false);
  // 「核实并退回」被拒、链上有候选转账时服务端回的那个哈希。包成对象:同一个哈希第二次回来
  // 也是新值,effect 会重跑 —— 字符串的话 React 认为没变,运营清空过的输入框就不会被再填上。
  const [candidate, setCandidate] = useState<{ txHash: string } | null>(null);
  const [refundForm] = Form.useForm<RefundValues>();
  const [confirmForm] = Form.useForm<ConfirmValues>();
  const [markPaidForm] = Form.useForm<MarkPaidValues>();

  // 打开时三份一起清空。与上面两个弹窗同一口径:不写在「核实处理」按钮的 onClick 里。
  useIsomorphicLayoutEffect(() => {
    if (!disputeRow) return;
    refundForm.setFieldsValue({ reason: '', attest: false });
    confirmForm.setFieldsValue({ txHash: '', reason: '' });
    markPaidForm.setFieldsValue({ method: 'onchain', txHash: '', ref: '', paidAt: undefined, payer: '', note: '' });
  }, [disputeRow, refundForm, confirmForm, markPaidForm]);

  // 候选哈希预填同理:提交函数只 setState,真正写进表单在这里。
  useIsomorphicLayoutEffect(() => {
    if (!disputeRow || !candidate) return;
    confirmForm.setFieldsValue({ txHash: candidate.txHash });
  }, [disputeRow, candidate, confirmForm]);

  // ⚠️ **页码与日期由调用方显式传入,不给默认值**(2026-09-11)。原来写的是 `pg = page`,
  // 而 `load` 被 useCallback 记住、依赖只有 `[message]` —— 默认值里的 `page` 永远是
  // **首次渲染**那一份(第 1 页、没有日期)。于是通过 / 拒绝 / 回填哈希 / 退回 / 重新打款之后的
  // 刷新、工具栏的「刷新」,都跳回第 1 页并**悄悄丢掉日期筛选**,而查询表单上还显示着那组日期 ——
  // 列表与屏幕上的条件对不上,零报错。改成必传之后漏传在 typecheck 就红;传的是不是当前那一份,
  // 由 `test/serverPageReload.test.ts` 钉着。
  // `page` 不能进依赖:下面那个 effect 依赖 `load`,而 `load` 每次都回写 total →
  // `page` 变 → `load` 变 → effect 再拉一次,死循环。
  const load = useCallback(async (st: StatusFilter, u: string, i: string, pg: typeof page) => {
    setLoading(true);
    try {
      const fetchPage = async (p: typeof page) => {
        const qs = new URLSearchParams({ status: st });
        if (u) qs.set('user', u);
        if (i) qs.set('id', i);
        // 分页与日期区间(2026-08-30):改之前硬顶 100 条、无日期筛选、无提示。
        applyPageParams(qs, p);
        const res = await fetch(`/api/admin/withdrawals?${qs.toString()}`);
        const json = await res.json();
        if (!json.ok) throw new Error(json.error || '加载失败');
        return json.data as { withdrawals: Withdrawal[]; total?: number };
      };
      let data = await fetchPage(pg);
      // 停在原页的连带:处理掉的恰好是末页最后一行时,那一页已经不存在了,退到新的末页 ——
      // 否则表格是空的、空态写着「当前没有提现申请」,页脚却还写着「共 N 条」。
      const back = pageBeyondEnd(pg, data.total ?? 0);
      if (back !== null) data = await fetchPage({ ...pg, page: back });
      setRows(data.withdrawals);
      setPage((s) => ({ ...s, ...(back !== null ? { page: back } : {}), total: data.total ?? 0 }));
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [message]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  // 首屏(默认 PENDING)已由服务端直出,挂载时**不再重复拉一次**;换筛选照常拉。
  const seeded = useRef(!!initialRows);
  useEffect(() => {
    if (seeded.current) { seeded.current = false; return; }
    // 换状态档 = 换筛选条件:回第一页,**日期与每页条数保留** —— 它们在 `page` 里,与查询表单上
    // 显示的是同一组条件。原来这里走的是 `load` 的默认值(首次渲染那份),切一下状态档,
    // 日期筛选就被悄悄丢掉,页码器还停在原来那一页。
    const next = { ...page, page: 1 };
    setPage(next);
    load(status, userQ, idQ, next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, status]);

  async function act(body: Record<string, unknown>, id: string, successMsg: string) {
    setBusyId(id);
    try {
      const res = await fetch('/api/admin/withdrawals', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '操作失败');
      // 闸开着时后端不执行,只建了一条待审申请 —— 文案必须说清「还没生效」,
      // 否则运营以为已经放行了(「以为发出去了其实在排队」)。
      if (json.data?.pending) {
        message.success(`已提交审批,等待 ${json.data.requiredCount} 人批准后才会生效`);
      } else {
        message.success(successMsg);
      }
      // **停在当前页、带着当前筛选刷新**:传的是这一刻屏幕上的 `page`(页码 + 每页条数 + 日期)。
      await load(status, userQ, idQ, page);
      return true;
    } catch (e) {
      message.error(e instanceof Error ? e.message : '操作失败');
      return false;
    } finally {
      setBusyId(null);
    }
  }

  async function submitReject() {
    if (!rejectRow) return;
    const values = await rejectForm.validateFields().catch(() => null);
    if (!values) return;
    setRejectSubmitting(true);
    const ok = await act({ action: 'reject', id: rejectRow.id, reason: values.reason?.trim() }, rejectRow.id, '已拒绝');
    setRejectSubmitting(false);
    if (ok) setRejectRow(null);
  }

  async function submitFail(reason: string) {
    if (!failRow) return;
    const ok = await act({ action: 'payout-fail', id: failRow.row.id, reason }, failRow.row.id, '已退回');
    if (ok) setFailRow(null);
  }

  async function submitSend() {
    if (!sendRow) return;
    const values = await sendForm.validateFields().catch(() => null);
    if (!values) return;
    setSendSubmitting(true);
    const ok = await act({ action: 'payout-sent', id: sendRow.id, txHash: values.txHash.trim() }, sendRow.id, '已记录打款,等待链上确认');
    setSendSubmitting(false);
    if (ok) setSendRow(null);
  }

  /**
   * 存疑单三种处置的提交。**不走 `act()`**:它把失败响应压成一句 Error,而「核实并退回」被拒时
   * 响应里还带着 `candidateTxHash` —— 丢了它,运营就得自己去链上找那笔候选转账。
   * 三种处置都不走审批闸(服务端没有 requireApproval),所以也不用处理 `pending` 那一支。
   */
  async function submitDispute() {
    if (!disputeRow) return;
    const row = disputeRow;
    let body: Record<string, unknown>;
    let okMsg: string;
    if (disputeMode === 'refund') {
      const v = await refundForm.validateFields().catch(() => null);
      if (!v) return;
      body = { action: 'payout-dispute-refund', id: row.id, reason: v.reason.trim(), attestNoOffTreasury: v.attest === true };
      okMsg = '已核实并退回,钱已回到玩家余额';
    } else if (disputeMode === 'confirm') {
      const v = await confirmForm.validateFields().catch(() => null);
      if (!v) return;
      body = { action: 'payout-dispute-confirm', id: row.id, txHash: v.txHash.trim(), reason: v.reason.trim() };
      okMsg = '已换成真实付款,等待链上确认到账';
    } else {
      const v = await markPaidForm.validateFields().catch(() => null);
      if (!v) return;
      const proof: ManualPayoutProof = v.method === 'offchain'
        ? { method: 'offchain', ref: (v.ref ?? '').trim(), paidAt: v.paidAt ?? '', payer: (v.payer ?? '').trim(), note: v.note.trim() }
        : { method: 'onchain', txHash: (v.txHash ?? '').trim(), note: v.note.trim() };
      body = { action: 'payout-dispute-mark-paid', id: row.id, proof };
      okMsg = '已标记为已付,这张单会常驻显示「人工标记已付」';
    }
    setDisputeSubmitting(true);
    try {
      const res = await fetch('/api/admin/withdrawals', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const json = (await res.json()) as { ok: boolean; error?: string; candidateTxHash?: string };
      if (!json.ok) {
        // 拒绝原因原样透出 —— 服务端每一条都写了运营的下一步(DISPUTE_MSG)。
        message.error(json.error || '操作失败');
        // 退回被拒且链上有候选:弹窗不关,直接切到「核实已打款」并把那笔预填好。
        if (disputeMode === 'refund' && json.candidateTxHash) {
          setDisputeMode('confirm');
          setCandidate({ txHash: json.candidateTxHash });
        }
        return;
      }
      message.success(okMsg);
      setDisputeRow(null);
      await load(status, userQ, idQ, page);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '操作失败');
    } finally {
      setDisputeSubmitting(false);
    }
  }

  // ── 列的形状(2026-08-09 用户验收后重排)────────────────────────────────────
  //
  // **上一版乱在哪**:账号那一格里塞了「账号 + 价值档 + 需审核」三样,而后两样是
  // 按数据有无渲染的 —— 于是每行的元素数在 1~3 之间跳,放不下就折行,**行高逐行不同**。
  // 交易记录页看着整齐,不是因为它信息少,是因为它每格恒定一个元素。
  //
  // **判据**(全后台通用):一格里元素的**数量**不许随数据变。可以放两样,
  // 但没有值的时候要占位(渲染「—」),不能整个消失。
  //
  // 据此这一版:账号只放账号;需审核单独成列;价值档、单号、打款哈希撤进详情抽屉
  // (撤列必须有落点 —— 见 admin-design.md 瘦身纪律,撤列丢信息不是瘦身是截肢)。
  //
  // **为什么是 7 列而不是 8**:1280 笔记本减去 224 侧栏与卡片留白,表格只剩 ~967px。
  // 8 列(合计 1200)必然横滚,而横滚 + 固定在右的操作列会把「时间」整列压在下面 ——
  // 看起来像少了一列。撤掉「单号」是代价最小的一刀:它是查询键不是扫描项,
  // 页面上方本来就有「按提现单号 / txHash」搜索框,全文单号在抽屉里可复制。
  const columns: ProColumns<Withdrawal>[] = [
    {
      // **必须给宽度**:不写宽度时 antd 拿 `scroll.x` 减去其余列的固定宽度当余量,
      // 余量小于内容宽度时**不换行也不省略,直接溢出压住右边那一列**(实机:账号
      // 「e2e_acq_last」与单号叠在一起)。所以这一列既给宽度,也给省略。
      //
      // 点账号开详情抽屉。**不把「详情」做成第三个行操作** —— 行操作 ≤2 是规范,
      // 而且这一页的行操作是「通过/拒绝」,再插一个只会稀释那两个。
      title: '账号', dataIndex: 'email', key: 'email', width: 150, ellipsis: true,
      render: (_, w) => <a onClick={() => setDetailRow(w)}>{w.email}</a>,
    },
    {
      // 风控标记单独成列:命中才有值,没命中占「—」。这样它有没有一眼可见,
      // 而**行高不受它影响** —— 上一版它是账号格里的第三个标签,有它的行就高一截。
      // 三档各一个固定形态(2026-09-18 T05):待审「需审核」· 曾被标记「曾标记」· 从未标记「—」。
      // 原来只看 `riskReview`,而放行时它被清成 false —— 放行过的单子与从没被标记过的长得一模一样,
      // 「谁顶着风控放行的」只能去翻审计日志。档位由读侧算好(`riskMark`),这里不另判。
      // 放行人放在悬停里而不是格子里:操作员名字是邮箱,86px 的格子放不下,折行又会让这一行比别的行高。
      title: '风控', key: 'risk', width: 86,
      render: (_, w) => (w.riskMark === 'review'
        // 悬停列出**全部**原因:`riskType` 是单值,一笔同时命中「大额提现」与
        // 「活动稽核」时它只保得住后写的那一个,而审核的人据此判断放不放行。
        // 命中拆单(2026-09-21 #33)时标签文案改成「拆单」——同一批地址被拆成多笔小额提现
        // 逃避单笔/日额度,与其余「需审核」原因(大额/异常/多账户关联)不是同一件事,
        // 顶着通用的「需审核」四个字,运营翻列表时看不出这批单子之间有关联。
        // 元素数量与颜色都不变(admin-design「一格里元素数量不许随数据变」),只换文案。
        ? (
          <Tooltip title={`${riskReasonText(w)} · ${w.riskNote}`}>
            <Tag color="red">{riskReasonTypeCodes(w).includes(SPLIT_WITHDRAWAL_FLAG) ? '拆单' : '需审核'}</Tag>
          </Tooltip>
        )
        : w.riskMark === 'flagged'
          ? (
            <Tooltip title={`曾标记:${w.riskNote} · ${riskReasonText(w)}`}>
              <Tag>曾标记</Tag>
            </Tooltip>
          )
          : <Text type="secondary">—</Text>),
    },
    // ⚠️ ProTable 的 render 首参是**渲染好的 dom**,不是原始值(antd Table 是 `(value, record)`)。
    // 迁移时这几处必须从 record 上取值,否则拿到的是一个 ReactNode 当字符串用。
    { title: '金额', key: 'amount', width: 116, render: (_, w) => <Space size={6}><Text style={{ fontFamily: 'monospace' }}>{w.amount}</Text><Text type="secondary">{w.currency}</Text></Space> },
    {
      title: '链 / 到账地址', key: 'payoutTarget', width: 184,
      render: (_, w) => w.network
        ? <Space direction="vertical" size={0}>
            {/* 不再重复币种 —— 金额列已经写了 USDT,这里再写一遍只是占宽度 */}
            <span><Tag color="geekblue">{w.networkLabel}</Tag></span>
            <Text copyable={{ text: w.toAddress ?? '' }} style={{ fontFamily: 'monospace', fontSize: 12 }}>
              {w.addressUrl ? <a href={w.addressUrl} target="_blank" rel="noreferrer">{shortAddr(w.toAddress)}</a> : shortAddr(w.toAddress)}
            </Text>
          </Space>
        // 恒定两行:没有链的(线下/法币)也占两行,否则这一格就成了新的行高变量
        : <Space direction="vertical" size={0}><Text type="secondary">线下 / 法币</Text><Text type="secondary" style={{ fontSize: 12 }}>—</Text></Space>,
    },
    {
      // **恒定两行**:第一行状态,第二行永远有东西 —— 打款状态 / 退回原因 / 「—」。
      title: '状态', dataIndex: 'status', key: 'status', width: 104,
      render: (_, w) => (
        <Space direction="vertical" size={2}>
          <StatusTag status={w.status} />
          {payoutTagOf(w) ? (
            // 悬停给出「为什么停在这」:广播前失败原因(failNote)优先,其次监听诊断
            // (checkNote,存疑单的诊断话也在这里)、退款原因(payoutError);退避中的单标注
            // 下次自动重试时刻(S2)—— 没有它,退避期在页面上看起来就是卡死。
            // 人工标记已付的单子悬停给证明摘要:那是这一档唯一的控制(留痕)。
            // 时间用 `T.dateTime`(字符串)而不是 `T.cell`:后者返回的是一个元素,
            // 塞进模板字符串会显示成「[object Object] 自动重试」。
            <Tooltip title={manualOf(w)
              ? manualPayoutSummary(manualOf(w) as ManualPayout, (v) => T.dateTime(v))
              : [
                w.payoutFailNote || w.payoutCheckNote || w.payoutError || null,
                w.payoutAttempts ? `已试 ${w.payoutAttempts} 次` : null,
                w.payoutStatus === 'QUEUED' && w.payoutRetryAt && new Date(w.payoutRetryAt) > new Date() ? `${T.dateTime(w.payoutRetryAt)} 自动重试` : null,
              ].filter(Boolean).join(' · ') || undefined}>
              <Tag color={payoutTagOf(w)?.color}>
                {w.payoutStatus === 'QUEUED' && w.payoutRetryAt && new Date(w.payoutRetryAt) > new Date()
                  ? `等待重试(第 ${(w.payoutAttempts ?? 0) + 1} 次)`
                  : payoutTagOf(w)?.label}
              </Tag>
            </Tooltip>
          ) : w.status === 'CANCELLED' ? (
            <Tooltip title={w.rejectReason || '这笔退回没有填原因 —— 玩家那边也只会看到一句「提现退回」'}>
              <Text type="secondary" style={{ fontSize: 12 }} ellipsis>
                {w.rejectReason ? `原因:${w.rejectReason}` : '未填原因'}
              </Text>
            </Tooltip>
          ) : (
            <Text type="secondary" style={{ fontSize: 12 }}>—</Text>
          )}
        </Space>
      ),
    },
    { title: '时间', dataIndex: 'createdAt', key: 'createdAt', width: 148, render: (_, w) => T.cell(w.createdAt) },
    {
      // **固定在右边**:8 列在 1280 笔记本上必然横滚,而「通过/拒绝」是这一页的目的。
      // 不固定的话运营每看一行都要先横向拖一次(实机截图里它被整个推出了视口)。
      title: '操作', key: 'actions', width: 152, fixed: 'right',
      render: (_, w) => {
        if (w.status === 'PENDING') {
          if (w.inApproval) {
            return (
              <Space size="small">
                <StatusTag status="IN_APPROVAL" />
                <Button size="small" disabled>通过</Button>
              </Space>
            );
          }
          return (
            <Space size="small">
              <Popconfirm
                title={w.riskReview ? '⚠ 该提现被风控标记为需审核' : '确认通过该提现?'}
                description={w.riskReview ? '请确认已核实无误后再放行。' : (w.network ? '通过后进入出款队列,由运营/签名服务打币。' : undefined)}
                okText={w.riskReview ? '已核实,放行' : '通过'} cancelText="取消"
                okButtonProps={w.riskReview ? { danger: true } : undefined}
                onConfirm={() => act({ action: 'approve', id: w.id, ackRisk: w.riskReview === true }, w.id, '已通过')}
              >
                {/* **「通过」恒定一种颜色。** 原来风控命中的行把它染成红色,于是同一列里
                    同一个按钮忽红忽紫,第一眼像两种不同的操作;而真正拦住人的是上面这个
                    二次确认(标题写明被风控标记、按钮文案改成「已核实,放行」、确认键是红的)。
                    风险提示归确认弹窗,颜色归语义:主色=正向,红=拒绝。 */}
                <Button size="small" type="primary" ghost loading={busyId === w.id}>通过</Button>
              </Popconfirm>
              <Button size="small" danger onClick={() => setRejectRow(w)}>拒绝</Button>
            </Space>
          );
        }
        if (w.status === 'PROCESSING' && w.payoutStatus === 'QUEUED') {
          return (
            <Space size="small">
              <Button size="small" type="primary" ghost loading={busyId === w.id} onClick={() => setSendRow(w)}>回填打款哈希</Button>
              {/* **原因必填**(T19):原来是 Popconfirm、不收原因,而服务端给了个
                  「运营标记打款失败」的默认值 —— 于是这笔钱退回去之后,事后谁也说不出为什么。
                  Popconfirm 放不下输入框,所以换成 Modal 二次确认(admin-design 弹层选型表)。 */}
              <Button size="small" danger loading={busyId === w.id} onClick={() => setFailRow({ row: w, kind: 'queued' })}>退回</Button>
            </Space>
          );
        }
        if (w.status === 'PROCESSING' && w.payoutStatus === 'STALLED') {
          return (
            <Space size="small">
              <Popconfirm
                title="重新打款?"
                description={`已失败 ${w.payoutAttempts ?? 0} 次${w.payoutFailNote ? `,最近原因:${w.payoutFailNote}` : ''}。请先按原因补足金库,再点确认 —— 送回队列后签名器会重新预检并打款(不是强制发)。`}
                okText="重新打款" cancelText="取消"
                onConfirm={() => act({ action: 'payout-retry', id: w.id }, w.id, '已送回打款队列')}
              >
                <Button size="small" type="primary" ghost loading={busyId === w.id}>重新打款</Button>
              </Popconfirm>
              {/* ⚠️ 这一颗走的**也是** `payout-fail`(不是存疑单那三个出口)—— 同一个接口、
                  同一道「原因必填」的闸。只改上面那一颗的话,这一颗会变成一个点下去必然
                  400 的按钮,而它是 STALLED 单退回玩家的唯一入口(纪律 ②⁷:两个落点各改各的)。 */}
              <Button size="small" danger loading={busyId === w.id} onClick={() => setFailRow({ row: w, kind: 'stalled' })}>退回</Button>
            </Space>
          );
        }
        if (w.status === 'PROCESSING' && w.payoutStatus === 'DISPUTED') {
          // 只放一个入口:三种处置(退回 / 换成真实付款 / 标记已付)互斥,在弹窗里选。
          // 平铺三个按钮既超出「行操作 ≤2」,也等于让运营先猜该点哪个。
          // 弹窗的处置档与候选哈希在这里复位(只是 setState);表单清空在 layout effect 里。
          return <Button size="small" type="primary" ghost onClick={() => { setDisputeMode('refund'); setCandidate(null); setDisputeRow(w); }}>核实处理</Button>;
        }
        if (w.status === 'PROCESSING' && w.payoutStatus === 'SENT') {
          return w.payoutCheckNote
            ? <Tooltip title={w.payoutCheckNote}><Text type="warning">确认中(有异常)</Text></Tooltip>
            : <Text type="secondary">链上确认中…</Text>;
        }
        return <Text type="secondary">—</Text>;
      },
    },
  ];

  return (
    <>
    <AdminPageHeader title="提现审核 / 出款" desc="待审核的提现在这里通过或拒绝;加密提现通过后进「打款中」队列,回填链上打款哈希后系统自动确认到账。" />
    <Space direction="vertical" size="large" style={{ width: '100%' }}>

      {/* ── ProTable 试点(2026-08-09)────────────────────────────────────────
          换掉「手写 Segmented + 两个 Search + Table」那一套。**业务逻辑一行没动**
          (load / act / 两个 Modal 原样),换的只是表格与筛选这一层,
          这样对比出来的差异是纯 UI 的。

          它带来的、原来每页都要自己实现的东西:
           · 列设置 + 密度切换 —— 运营自己决定看哪几列、看多密(8 列在 1280 上放不下,
             以前只能横向拖;现在可以关掉不关心的列)
           · 工具栏、刷新、加载态、空态位置统一
           · `scroll.x` 由内容算,不再写死 'max-content'(那会在放得下时也挂出滚动条)

          筛选**仍用 Segmented + 两个搜索框**,没换成 ProTable 的查询表单 ——
          这一页的主筛选是「状态档」,分段控件一眼可见、一次点击;
          折进查询表单反而多一步。工具栏组件形态服从内容,不是有什么用什么。 */}
      {/* 其余条件收进查询表单(2026-09-06「二档」);**状态档留在工具栏**里即时生效 ——
          「看待审的」是这一页最常做的事,折进表单会从一次点击变成两次。
          ⚠️ 日期仍是 `YYYY-MM-DD`,由后端按**租户时区**换算(ADR-42)。 */}
      <AdminQueryFilter
        onQuery={(v) => {
          const [from, to] = queryDateRange(v.range);
          const nu = queryText(v.user); const nq = queryText(v.q);
          const next = { ...page, from, to, page: 1 };   // 换筛选条件要回第一页
          setUserQ(nu); setIdQ(nq); setPage(next);
          void load(status, nu, nq, next);
        }}
        onReset={() => {
          const next = { ...page, from: null, to: null, page: 1 };
          setUserQ(''); setIdQ(''); setPage(next);
          void load(status, '', '', next);
        }}
      >
        <ProFormDateRangePicker name="range" label="日期" fieldProps={{ allowEmpty: [true, true] }} />
        <ProFormText name="user" label="用户账号" placeholder="按用户账号" />
        {/* **初值要回填到框里**(2026-09-11):风控页带着 `?id=` 跳过来时列表已经筛过了,
            框却是空的 —— 运营看到「共 1 条」会以为待审就这一条,而不是「我在筛一个单号」。 */}
        <ProFormText name="q" label="单号" placeholder="按提现单号 / txHash" initialValue={initialId || undefined} />
      </AdminQueryFilter>
      <ProTable<Withdrawal>
        rowKey="id"
        columns={columns}
        dataSource={rows}
        loading={loading}
        actionRef={proRef}
        search={false}
        options={{ reload: () => load(status, userQ, idQ, page), density: false, setting: false, fullScreen: false }}
        cardBordered
        // 各列固定宽度之和(150+86+116+184+104+148+152 = 940),**低于 1280 屏上表格的
        // 可用宽度 ~967** —— 所以默认不出横滚条。写小了列会溢出压住右邻;写大了本可
        // 放下的屏也会挂滚动条。改任一列宽,这个数要跟着改。
        scroll={{ x: 940 }}
        locale={{ emptyText: <AdminEmpty text="当前没有提现申请 —— 玩家发起提现后会出现在这里" /> }}
        pagination={serverPagination(page, (p, ps) => {
            const next = { ...page, page: p, pageSize: ps };
            setPage(next); void load(status, userQ, idQ, next);
          })}
        toolbar={{
          // 主筛选放工具栏左侧,和「列设置/密度/刷新」同一行 —— 少一层卡片嵌套
          filter: (
            <Segmented<StatusFilter> options={STATUS_OPTIONS} value={status} onChange={(v) => setStatus(v)} />
          ),
        }}
      />

      {/* 提现详情。列表撤下来的信息在这里必须找得到,否则撤列 = 丢信息。
          只读 + 复制,不放操作 —— 操作留在行上,免得同一件事两个入口。 */}
      <Drawer title="提现详情" width={420} open={!!detailRow} onClose={() => setDetailRow(null)} destroyOnHidden>
        {detailRow && (
          <Descriptions column={1} size="small" bordered>
            <Descriptions.Item label="账号">{detailRow.email}</Descriptions.Item>
            <Descriptions.Item label="画像价值档">
              {detailRow.valueBand && detailRow.valueBand !== 'none'
                ? <Space size={6}><Tag color={detailRow.valueBand === 'S' ? 'gold' : undefined}>{detailRow.valueBand}</Tag><Text type="secondary" style={{ fontSize: 12 }}>仅供参考,不构成审核依据</Text></Space>
                : <Text type="secondary">未评级</Text>}
            </Descriptions.Item>
            <Descriptions.Item label="风控标记">
              {/* 全部原因,与列表悬停同一个函数(口径只有一份);另外写明这一档的处置 —— 谁放行的,或还待核实。 */}
              {detailRow.riskMark === 'review' || detailRow.riskMark === 'flagged'
                ? (
                  <Space size={6} wrap>
                    {detailRow.riskMark === 'review' ? <Tag color="red">需审核</Tag> : <Tag>曾标记</Tag>}
                    <Text>{riskReasonText(detailRow)}</Text>
                    {detailRow.riskSeverity ? <Text type="secondary">({detailRow.riskSeverity})</Text> : null}
                    <Text type="secondary">{detailRow.riskNote}</Text>
                  </Space>
                )
                : <Text type="secondary">未命中</Text>}
            </Descriptions.Item>
            <Descriptions.Item label="提现单号"><Text copyable style={{ fontFamily: 'monospace', fontSize: 12 }}>{detailRow.id}</Text></Descriptions.Item>
            <Descriptions.Item label="申请金额"><Text style={{ fontFamily: 'monospace' }}>{detailRow.amount} {detailRow.currency}</Text></Descriptions.Item>
            <Descriptions.Item label="实际到账">{detailRow.netUsd ? <Text style={{ fontFamily: 'monospace' }}>{detailRow.netUsd} {detailRow.token}</Text> : <Text type="secondary">—</Text>}</Descriptions.Item>
            <Descriptions.Item label="链">{detailRow.networkLabel ?? <Text type="secondary">线下 / 法币</Text>}</Descriptions.Item>
            <Descriptions.Item label="到账地址">
              {detailRow.toAddress
                ? <Text copyable={{ text: detailRow.toAddress }} style={{ fontFamily: 'monospace', fontSize: 12, wordBreak: 'break-all' }}>
                    {detailRow.addressUrl ? <a href={detailRow.addressUrl} target="_blank" rel="noreferrer">{detailRow.toAddress}</a> : detailRow.toAddress}
                  </Text>
                : <Text type="secondary">—</Text>}
            </Descriptions.Item>
            <Descriptions.Item label="打款交易">
              {detailRow.txHash
                ? <Text copyable={{ text: detailRow.txHash }} style={{ fontFamily: 'monospace', fontSize: 12, wordBreak: 'break-all' }}>
                    {detailRow.txUrl ? <a href={detailRow.txUrl} target="_blank" rel="noreferrer">{detailRow.txHash}</a> : detailRow.txHash}
                  </Text>
                // 链下「标记已付」本来就没有交易哈希 —— 只看有没有哈希的话,同一抽屉会同时写着
                // 「人工标记已付」与「还没打款」(关卡验收 R-3)。
                : manualOf(detailRow)?.method === 'offchain'
                  ? <Text type="secondary">链下付款,没有链上交易(证明见「人工付款证明」)</Text>
                  : <Text type="secondary">还没打款</Text>}
            </Descriptions.Item>
            <Descriptions.Item label="打款状态">
              {payoutTagOf(detailRow)
                ? (
                  <Tooltip title={manualOf(detailRow) ? manualPayoutSummary(manualOf(detailRow) as ManualPayout, (v) => T.dateTime(v)) : undefined}>
                    <Tag color={payoutTagOf(detailRow)?.color}>{payoutTagOf(detailRow)?.label}</Tag>
                  </Tooltip>
                )
                : <Text type="secondary">—</Text>}
            </Descriptions.Item>
            <Descriptions.Item label="打款失败原因">{detailRow.payoutFailNote || detailRow.payoutError || <Text type="secondary">—</Text>}</Descriptions.Item>
            <Descriptions.Item label="失败次数 / 下次重试">
              {detailRow.payoutAttempts
                ? <Text>{`已试 ${detailRow.payoutAttempts} 次`}{detailRow.payoutStatus === 'QUEUED' && detailRow.payoutRetryAt && new Date(detailRow.payoutRetryAt) > new Date() ? ` · ${''}下次自动重试 ` : ''}{detailRow.payoutStatus === 'QUEUED' && detailRow.payoutRetryAt && new Date(detailRow.payoutRetryAt) > new Date() ? T.cell(detailRow.payoutRetryAt) : null}</Text>
                : <Text type="secondary">—</Text>}
            </Descriptions.Item>
            <Descriptions.Item label="确认诊断">{detailRow.payoutCheckNote || <Text type="secondary">—</Text>}</Descriptions.Item>
            {/* 存疑记录:两项恒定各占一行、没有就写「—」,不按有无增减行数。
                未结案时挂错的那条哈希还记在「打款交易」上,这里只说一句去哪看。 */}
            <Descriptions.Item label="存疑记录">
              {detailRow.disputedTxHash || detailRow.disputedWith || detailRow.payoutStatus === 'DISPUTED'
                ? (
                  <Space direction="vertical" size={2}>
                    <Text style={{ fontSize: 12 }}>
                      挂错的哈希:
                      {detailRow.disputedTxHash
                        ? <Text copyable={{ text: detailRow.disputedTxHash }} style={{ fontFamily: 'monospace', fontSize: 12, wordBreak: 'break-all' }}>
                            {detailRow.disputedTxUrl ? <a href={detailRow.disputedTxUrl} target="_blank" rel="noreferrer">{detailRow.disputedTxHash}</a> : detailRow.disputedTxHash}
                          </Text>
                        : <Text type="secondary" style={{ fontSize: 12 }}>{detailRow.payoutStatus === 'DISPUTED' ? '尚未结案,仍记在上面「打款交易」' : '—'}</Text>}
                    </Text>
                    <Text style={{ fontSize: 12 }}>
                      占用方单号:
                      {detailRow.disputedWith
                        ? <Text copyable style={{ fontFamily: 'monospace', fontSize: 12 }}>{detailRow.disputedWith}</Text>
                        : <Text type="secondary" style={{ fontSize: 12 }}>—</Text>}
                    </Text>
                  </Space>
                )
                : <Text type="secondary">—</Text>}
            </Descriptions.Item>
            <Descriptions.Item label="人工付款证明">
              {manualOf(detailRow)
                ? <ManualPayoutProofView m={manualOf(detailRow) as ManualPayout} txUrl={detailRow.txHash === manualOf(detailRow)?.txHash ? detailRow.txUrl ?? null : null} fmt={(v) => T.dateTime(v)} />
                : <Text type="secondary">—</Text>}
            </Descriptions.Item>
            <Descriptions.Item label="退回原因">
              {detailRow.status === 'CANCELLED'
                ? (detailRow.rejectReason || <Text type="secondary">未填 —— 玩家那边只会看到一句「提现退回」</Text>)
                : <Text type="secondary">—</Text>}
            </Descriptions.Item>
            <Descriptions.Item label="申请时间">{T.cell(detailRow.createdAt)}</Descriptions.Item>
          </Descriptions>
        )}
      </Drawer>

      <ReasonConfirmModal
        open={!!failRow} title={`标记打款失败并退回余额${failRow ? ` · ${failRow.row.email}` : ''}`} okText="确认退回"
        submitting={busyId === failRow?.row.id}
        onCancel={() => setFailRow(null)} onOk={submitFail}
        reasonLabel="失败原因" maxLength={300}
        placeholder="例:金库 gas 不足,今日无法打款,先退回玩家余额"
        extra="只给内部看(不发给玩家),但它会写进这张单子的失败说明与审计流水 —— 事后查「这笔为什么退了」只能靠它。"
      >
        {/* ⚠️ 回显的是**整单金额**(`amount` + `currency`),不是 `netUsd`(扣完手续费的净额)——
            `postPayoutRefund` 退的是 net + fee 的**全额**。实机走查抓到两件事:原来写 `netUsd`
            数字比真退的少一截;而且没接真实出款币时 `netUsd` / `token` 都是 null,屏幕上只剩一个
            光秃秃的数。`amount` 这一列**已经是换算好的小数串**(读侧 `fromMinorUnits`),
            **不许再喂给 `fmtUsd`**(它收的是分,会当场抛 `Cannot convert 80.00 to a BigInt` 把整页打成错误页)。 */}
        将把 <b>{failRow?.row.amount} {failRow?.row.currency}</b>(整单金额,含手续费)全额退回玩家余额,这笔提现置为失败并关闭。
        {failRow?.kind === 'stalled'
          ? <>该单已失败 <b>{failRow?.row.payoutAttempts ?? 0}</b> 次、钱未上链;退回后玩家余额恢复。</>
          : <>仅用于<b>尚未链上广播</b>的情况;系统会先查一遍链上有没有这笔付款,查不了就拒绝退回(防重复打款)。</>}
      </ReasonConfirmModal>
      <Modal title={`拒绝提现${rejectRow ? ` · ${rejectRow.email}` : ''}`} open={!!rejectRow} onOk={submitReject} onCancel={() => setRejectRow(null)}
        confirmLoading={rejectSubmitting} okText="确认拒绝" okButtonProps={{ danger: true }} cancelText="取消" destroyOnHidden>
        <Form form={rejectForm} layout="vertical" preserve={false}>
          {/* 必填(2026-08-11):服务端也校验非空,前端这条只是提前告诉运营,
              不是唯一的闸 —— 只在前端拦等于没拦。 */}
          <Form.Item label="拒绝原因(会展示给玩家)" name="reason" required
            rules={[{ required: true, whitespace: true, message: '请填写拒绝原因 —— 它会展示给玩家,也是 AI 客服唯一能答「为什么」的依据' }]}
            extra="这句话会出现在玩家的余额记录里、和退回的那笔钱在一起,AI 客服也会原样转述 —— 请写玩家看得懂的话,不要写内部代号。">
            <TextArea rows={3} placeholder="例:收款地址与实名信息不符,请在个人中心更新后重新提交" maxLength={200} showCount />
          </Form.Item>
        </Form>
      </Modal>

      <Modal title={`回填打款哈希${sendRow ? ` · ${sendRow.email}` : ''}`} open={!!sendRow} onOk={submitSend} onCancel={() => setSendRow(null)}
        confirmLoading={sendSubmitting} okText="提交" cancelText="取消" destroyOnHidden>
        {sendRow && (
          <div style={{ marginBottom: 12 }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              请用你的金库钱包在 <b>{sendRow.networkLabel}</b> 向 <Text code style={{ fontFamily: 'monospace' }}>{sendRow.toAddress}</Text> 转 <b>{sendRow.netUsd} {sendRow.token}</b>,再把交易哈希填入下方。系统会校验链上内容(收款方/代币/金额)并达确认数后标记到账。
            </Text>
          </div>
        )}
        <Form form={sendForm} layout="vertical" preserve={false}>
          {/* 哈希形状**按这一单的链族**判(2026-08-12 盘点查出)。原来写死 EVM 的
              `0x…` 正则,而 Tron 的哈希不带 0x —— 运营在这个框里根本填不进去,
              而钱可能已经打出去了。判定与服务端**共用同一个纯函数**,不在这里另写正则。 */}
          <Form.Item
            label="打款交易哈希(txHash)"
            name="txHash"
            extra={sendRow?.networkFamily ? `${sendRow.networkLabel} 的哈希是${TX_HASH_SHAPE[sendRow.networkFamily].hint}` : undefined}
            rules={[
              { required: true, message: '请填写 txHash' },
              {
                validator: (_, v: string) => (!v || isValidTxHash(v, sendRow?.networkFamily ?? null)
                  ? Promise.resolve()
                  : Promise.reject(new Error(sendRow?.networkFamily
                      ? `格式不对 —— 需要${TX_HASH_SHAPE[sendRow.networkFamily].hint}`
                      : 'txHash 格式不正确'))),
              },
            ]}
          >
            <Input placeholder={sendRow?.networkFamily === 'TRON' ? '不带 0x 的 64 位十六进制' : '0x…'} style={{ fontFamily: 'monospace' }} />
          </Form.Item>
        </Form>
      </Modal>

      {/* 存疑单「核实处理」。动钱 / 不可逆 → 关键数字回显 + 原因必填(弹层选型表)。
          三份表单都挂着、按处置切换显示,理由见上面 disputeRow 那段注释。 */}
      <Modal title={`核实处理 · 打款存疑${disputeRow ? ` · ${disputeRow.email}` : ''}`} open={!!disputeRow} width={600}
        onOk={submitDispute} onCancel={() => setDisputeRow(null)} confirmLoading={disputeSubmitting}
        okText={DISPUTE_OK_TEXT[disputeMode]} okButtonProps={disputeMode === 'refund' ? { danger: true } : undefined}
        cancelText="取消" destroyOnHidden>
        {disputeRow && (
          <Descriptions column={1} size="small" bordered style={{ marginBottom: 16 }}>
            <Descriptions.Item label="申请金额"><Text style={{ fontFamily: 'monospace' }}>{disputeRow.amount} {disputeRow.currency}</Text></Descriptions.Item>
            <Descriptions.Item label="应付">{disputeRow.netUsd ? <Text style={{ fontFamily: 'monospace' }}>{disputeRow.netUsd} {disputeRow.token}</Text> : <Text type="secondary">—</Text>}</Descriptions.Item>
            <Descriptions.Item label="记录的哈希">
              {disputeRow.txHash
                ? <Text copyable={{ text: disputeRow.txHash }} style={{ fontFamily: 'monospace', fontSize: 12, wordBreak: 'break-all' }}>
                    {disputeRow.txUrl ? <a href={disputeRow.txUrl} target="_blank" rel="noreferrer">{disputeRow.txHash}</a> : disputeRow.txHash}
                  </Text>
                : <Text type="secondary">—</Text>}
            </Descriptions.Item>
            <Descriptions.Item label="占用方单号">
              {disputeRow.disputedWith
                ? <Text copyable style={{ fontFamily: 'monospace', fontSize: 12 }}>{disputeRow.disputedWith}</Text>
                : <Text type="secondary">—</Text>}
            </Descriptions.Item>
            <Descriptions.Item label="诊断">{disputeRow.payoutCheckNote || <Text type="secondary">—</Text>}</Descriptions.Item>
          </Descriptions>
        )}
        <Segmented<DisputeMode> block options={DISPUTE_MODES} value={disputeMode} onChange={(v) => setDisputeMode(v)} style={{ marginBottom: 16 }} />

        <div hidden={disputeMode !== 'refund'}>
          <div style={{ marginBottom: 12 }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              系统会再核对:占用这条转账的单子仍在且已到账、这条转账确实属于那一单、本单在链上没有别的付款。全部通过才退回,钱回到玩家余额;任一项不过会说明原因和下一步。
            </Text>
          </div>
          <Form form={refundForm} layout="vertical" preserve={false}>
            <Form.Item label="原因" name="reason" rules={REASON_RULES} extra="写进审计日志,是事后追责唯一能问的依据。">
              <TextArea rows={3} maxLength={300} showCount placeholder="例:已核对链上,那条转账付的是占用它的那一单,本单确实没有付过" />
            </Form.Item>
            {/* 必勾且必须为 true:系统只认得已登记出款钱包发出的转账,别处付的款它是瞎的。 */}
            <Form.Item name="attest" valuePropName="checked"
              rules={[{ validator: (_, v) => (v === true ? Promise.resolve() : Promise.reject(new Error('请先勾选这一项 —— 系统看不见别处付的款,只能靠你确认'))) }]}>
              <Checkbox>我确认这笔提现没有通过已登记出款钱包以外的任何方式付过款(系统看不见那类付款,这一勾是唯一的防线)</Checkbox>
            </Form.Item>
          </Form>
        </div>

        <div hidden={disputeMode !== 'confirm'}>
          <div style={{ marginBottom: 12 }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              填入真实付款的那笔交易哈希。系统会当场查链:必须是已登记出款钱包发出,收款方 / 币种 / 金额对得上;通过后这张单回到「确认中」,由系统等链上确认后到账。
            </Text>
          </div>
          <Form form={confirmForm} layout="vertical" preserve={false}>
            <Form.Item label="真实付款的交易哈希" name="txHash" rules={txHashRules(disputeRow?.networkFamily)}
              extra={disputeRow?.networkFamily ? `${disputeRow.networkLabel} 的哈希是${TX_HASH_SHAPE[disputeRow.networkFamily].hint}` : undefined}>
              <Input placeholder={disputeRow?.networkFamily === 'TRON' ? '不带 0x 的 64 位十六进制' : '0x…'} style={{ fontFamily: 'monospace' }} />
            </Form.Item>
            <Form.Item label="原因" name="reason" rules={REASON_RULES}>
              <TextArea rows={2} maxLength={300} showCount placeholder="例:签名器补发了一笔,记录的那条是另一单的" />
            </Form.Item>
          </Form>
        </div>

        <div hidden={disputeMode !== 'markPaid'}>
          <Alert type="warning" showIcon style={{ marginBottom: 12 }}
            message="不走审批,提交即结为已到账"
            description="账本不动(钱在申请提现时已扣);标错的代价由玩家承担(少拿钱)。这张单会常驻显示「人工标记已付」与你填的证明和操作人。" />
          <Form form={markPaidForm} layout="vertical" preserve={false} initialValues={{ method: 'onchain' }}>
            <Form.Item label="付款方式" name="method" rules={[{ required: true, message: '请选择付款方式' }]}>
              <Radio.Group>
                <Radio value="onchain">链上转账(任何钱包,含交易所提币)</Radio>
                <Radio value="offchain">链下付款(银行 / 现金 / 其它)</Radio>
              </Radio.Group>
            </Form.Item>
            {/* 按方式切字段:链上只要哈希(系统当场核对,发出方不限);链下核对不了,证明字段全部必填。 */}
            <Form.Item noStyle shouldUpdate={(a, b) => a.method !== b.method}>
              {({ getFieldValue }) => (getFieldValue('method') === 'offchain'
                ? (
                  <>
                    <Form.Item label="凭证号" name="ref" rules={[{ required: true, whitespace: true, message: '请填写凭证号(银行流水号 / 收据号等)' }]}>
                      <Input maxLength={200} placeholder="银行流水号 / 收据号" />
                    </Form.Item>
                    {/* 付款时间按租户时区解释(T26):原来裸 DatePicker + toISOString 按运营电脑的时区存,换台电脑就差几个小时。 */}
                    <Form.Item label={`付款时间(${T.tzLabel})`} name="paidAt" rules={[{ required: true, message: '请选择付款时间' }]}>
                      <TenantDateTimePicker style={{ width: '100%' }} disableFuture />
                    </Form.Item>
                    <Form.Item label="付款方" name="payer" rules={[{ required: true, whitespace: true, message: '请填写付款方' }]}>
                      <Input maxLength={200} placeholder="付款的账户 / 经手人" />
                    </Form.Item>
                  </>
                )
                : (
                  <Form.Item label="交易哈希" name="txHash" rules={txHashRules(disputeRow?.networkFamily)}
                    extra="发出方不限(含交易所提币);系统会当场核对收款方 / 币种 / 金额,确认数不够会被拒,稍后再点即可。">
                    <Input placeholder={disputeRow?.networkFamily === 'TRON' ? '不带 0x 的 64 位十六进制' : '0x…'} style={{ fontFamily: 'monospace' }} />
                  </Form.Item>
                ))}
            </Form.Item>
            <Form.Item label="说明" name="note" rules={[{ required: true, whitespace: true, message: '请填写说明 —— 它会常驻显示在这张单上' }]}>
              <TextArea rows={2} maxLength={300} showCount placeholder="例:签名器故障,财务从交易所账户手动提币给玩家" />
            </Form.Item>
          </Form>
        </div>
      </Modal>
    </Space>
    </>
  );
}

/** 详情抽屉里的「人工付款证明」:逐项列出,链上那一档的哈希能点开区块浏览器。 */
const ManualPayoutProofView = ({ m, txUrl, fmt }: { m: ManualPayout; txUrl: string | null; fmt: (v: string | null) => string }) => (
  <Space direction="vertical" size={2}>
    <Space size={6} wrap>
      <Tag color="orange">{m.method === 'offchain' ? '链下付款' : '链上转账'}</Tag>
      <Text type={m.verified === 'onchain' ? 'success' : 'warning'}>{m.verified === 'onchain' ? '链上已核对' : '链下未核对'}</Text>
    </Space>
    {m.method === 'offchain'
      ? (
        <>
          <Text style={{ fontSize: 12 }}>凭证号:{m.ref ?? '—'}</Text>
          <Text style={{ fontSize: 12 }}>付款时间:{fmt(m.paidAt)}</Text>
          <Text style={{ fontSize: 12 }}>付款方:{m.payer ?? '—'}</Text>
        </>
      )
      : (
        <Text style={{ fontSize: 12 }}>
          交易哈希:
          {m.txHash
            ? <Text copyable={{ text: m.txHash }} style={{ fontFamily: 'monospace', fontSize: 12, wordBreak: 'break-all' }}>
                {txUrl ? <a href={txUrl} target="_blank" rel="noreferrer">{m.txHash}</a> : m.txHash}
              </Text>
            : '—'}
        </Text>
      )}
    <Text style={{ fontSize: 12 }}>说明:{m.note ?? '—'}</Text>
    <Text type="secondary" style={{ fontSize: 12 }}>{m.by ?? '—'} 于 {fmt(m.at)} 标记</Text>
  </Space>
);
