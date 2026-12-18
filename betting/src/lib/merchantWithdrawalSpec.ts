/**
 * **商户出金登记 · 口径纯层**(T10e 第②段,战役「对账优化」;任务卡
 * `docs/campaigns/2026-09-02-对账优化/task-10e-商户出金登记.md`,台账 D-556 / D-560 / D-562 / D-563)。
 * 无 IO、不带 `server-only`。IO 层 `merchantWithdrawals.ts` 只把这里的结论落库。
 *
 * ── 它是什么 ────────────────────────────────────────────────────────────────
 * 运营从通道商户余额提钱后,在「法币渠道对账 → 余额粗核」登记一笔;第二个人在审批中心批准后,
 * 这笔登记才「已生效」,余额粗核(D06)判定时把窗口内已生效的登记合计从差额里扣掉。
 *
 * ── 口径(承重,改之前先读台账 D-562)───────────────────────────────────────
 * · **登记金额 = 商户余额实际少掉的数**(PO 原话:进余额时已扣通道手续费,出金填余额实际少掉的数)。
 *   只有一个金额,通道若另收出金手续费也含在里面,**不设手续费字段**。> 0。
 * · **币种必须等于该通道余额的币种**(`expectedCurrency`:该通道最近一张余额快照的币种;
 *   还没有快照时取通道适配器声明的币种 —— 快照写入时已校验两者相等,二者同一个值)。
 * · **只追加 + 状态单向**:`PENDING → CONFIRMED | VOID`,金额 / 时间 / 单号不改;登记错了走「驳回后重登」。
 * · 「已驳回 / 已过期 / 已撤回 / 执行失败」**不落状态**:行仍是 `PENDING`,展示状态由审批单推导
 *   ({@link displayStatusOf})。
 *
 * ── 判定层不认识任何具体通道 ────────────────────────────────────────────────
 * 与 `fiatBalanceSpec.ts` 同一条约束(`test/fiatReconSpecChannelNeutral.test.ts` 扫描面含本文件):
 * 本文件不许出现任何具体通道的名字与它专有的字段。
 */

/** 出金单号最长多少字(通道单号通常 20–40 位,留余量)。 */
export const EXTERNAL_REF_MAX = 128;
/** 备注最长多少字。 */
export const NOTE_MAX = 500;
/** 出金时刻最多允许比服务器时钟晚多少(运营手表与服务器的钟差);超过 = 填了未来时间,拒绝。 */
export const WITHDRAWN_AT_FUTURE_SKEW_MS = 5 * 60_000;
/**
 * 没挂上审批单的待批行,插行多久之后才视同「提交审批中途失败留下的孤行」。
 * 插行与提交审批之间正常只隔几十毫秒;宽限期内同单号再登记(典型是连点两次提交)回 409「正在提交」,
 * 不去作废一行可能还在提交途中的登记。桥接文件在提交失败时会当场把孤行作废,这条宽限只管「连那一步都没跑成」(进程崩溃)。
 */
export const ORPHAN_GRACE_MS = 60_000;
/** 列表每页条数上限。 */
export const LIST_PAGE_SIZE_MAX = 50;

// ── ① 提交校验 ──────────────────────────────────────────────────────────────

export interface RegistrationDraft {
  /** 已换算成最小单位的金额(展示单位 → 最小单位由调用方经 `money.ts` 换,换不了的在那一步就拒)。 */
  amountMinor: bigint;
  currency: string;
  /** 该通道余额的币种(见文件头)。 */
  expectedCurrency: string;
  withdrawnAt: Date;
  externalRef: string;
  note: string | null;
  now: Date;
}

export interface RegistrationValue {
  amountMinor: bigint;
  currency: string;
  withdrawnAt: Date;
  externalRef: string;
  note: string | null;
}

export type RegistrationCheck = { ok: true; value: RegistrationValue } | { ok: false; error: string };

/**
 * 一笔登记能不能提交。**拒绝一律带一句人能看懂的原因**(接口原样回给运营,400)。
 * 单号与备注去首尾空白后判;空备注存 `null`。
 */
export function validateRegistration(d: RegistrationDraft): RegistrationCheck {
  if (d.amountMinor <= 0n) return { ok: false, error: '出金金额必须大于 0' };
  if (d.currency !== d.expectedCurrency) {
    return { ok: false, error: `币种 ${d.currency} 与该通道余额的币种 ${d.expectedCurrency} 不一致` };
  }
  if (Number.isNaN(d.withdrawnAt.getTime())) return { ok: false, error: '出金时刻格式不对' };
  if (d.withdrawnAt.getTime() > d.now.getTime() + WITHDRAWN_AT_FUTURE_SKEW_MS) {
    return { ok: false, error: '出金时刻不能晚于现在' };
  }
  const externalRef = d.externalRef.trim();
  if (!externalRef) return { ok: false, error: '请填写通道侧的出金单号' };
  if (externalRef.length > EXTERNAL_REF_MAX) return { ok: false, error: `出金单号最长 ${EXTERNAL_REF_MAX} 个字符` };
  const note = d.note?.trim() ? d.note.trim() : null;
  if (note && note.length > NOTE_MAX) return { ok: false, error: `备注最长 ${NOTE_MAX} 个字` };
  return { ok: true, value: { amountMinor: d.amountMinor, currency: d.currency, withdrawnAt: d.withdrawnAt, externalRef, note } };
}

// ── ② 同单号重登 ────────────────────────────────────────────────────────────

/**
 * 占着同一个单号的旧行此刻的样子。`approval` = 它挂的那张审批单,**已按审批内核的惰性过期口径归一**
 * (`approvalSpec.staleVerdict`:待批超 7 天视同已过期、执行中超时视同执行失败 —— 由 IO 层归一后传进来,
 * 这里不重算时限);没挂上审批单(`approvalRequestId` 为空)或那张单查不到 = `null`。
 */
export interface HolderState {
  status: 'PENDING' | 'CONFIRMED' | 'VOID';
  approvalRequestId: string | null;
  approval: { status: string } | null;
  /** 旧行插入时刻与此刻(孤行宽限期用,见 {@link ORPHAN_GRACE_MS})。 */
  createdAt: Date;
  now: Date;
}

export type ReregisterDecision =
  | { action: 'void_and_insert'; why: string }
  | { action: 'conflict'; error: string };

/** 审批单已经不可能再批准的终态 —— 挂着它的登记行可以作废让位。 */
const DEAD_APPROVAL_STATUSES = new Set(['REJECTED', 'CANCELLED', 'EXPIRED', 'FAILED']);

/**
 * 同 (租户, 通道, 单号) 已有一行占着占位列时,新登记该怎么办(任务卡第 1 节第 2 条 + 指挥官补充):
 * · 旧行已生效 → 409(同一笔出金不许登两次);
 * · 旧行待批,审批单还活着(待批 / 执行中)→ 409(等它批完或驳回);
 * · 旧行待批,审批单已驳回 / 过期 / 撤回 / 执行失败 → 旧行作废让位;
 * · 旧行待批,**没挂上审批单**(插行后提交审批中途失败留下的孤行,或挂的那张单已不存在)→ 过了宽限期
 *   ({@link ORPHAN_GRACE_MS})就作废让位 —— 否则它会永远占着这个单号、又没有审批单可驳回(指挥官 2026-09-28
 *   补充要求);宽限期内 → 409「正在提交」(连点两次提交不该把前一次作废);
 * · 审批单已通过而行还是待批(不应出现:通过即执行、执行只翻这一行)→ 409,不猜。
 */
export function reregisterDecision(h: HolderState): ReregisterDecision {
  if (h.status === 'CONFIRMED') return { action: 'conflict', error: '这个出金单号已登记并生效,不能重复登记' };
  if (h.status === 'VOID') return { action: 'void_and_insert', why: '旧行已作废' };
  if (!h.approvalRequestId || !h.approval) {
    if (h.now.getTime() - h.createdAt.getTime() < ORPHAN_GRACE_MS) {
      return { action: 'conflict', error: '这个出金单号的登记正在提交审批,请稍候再试' };
    }
    return { action: 'void_and_insert', why: '旧登记没有挂上审批单(提交审批中途失败),作废让位' };
  }
  if (DEAD_APPROVAL_STATUSES.has(h.approval.status)) {
    return { action: 'void_and_insert', why: `旧登记的审批单已${approvalWord(h.approval.status)},作废让位` };
  }
  if (h.approval.status === 'PENDING' || h.approval.status === 'EXECUTING') {
    return { action: 'conflict', error: '这个出金单号已有一笔登记在等审批,请等它批准或驳回后再登' };
  }
  return { action: 'conflict', error: `这个出金单号的旧登记状态异常(审批单 ${h.approval.status}、登记仍待批),请联系技术核实` };
}

function approvalWord(status: string): string {
  switch (status) {
    case 'REJECTED': return '被驳回';
    case 'CANCELLED': return '撤回';
    case 'EXPIRED': return '过期';
    case 'FAILED': return '执行失败';
    default: return status;
  }
}

// ── ③ 列表上的展示状态 ──────────────────────────────────────────────────────

/** 列表展示状态(状态词登记在后台 `STATUS_TAGS` 的 `MWR_` 一族,见 `merchantWithdrawalStatusKey`)。 */
export type RegistrationDisplayStatus =
  | 'PENDING' | 'CONFIRMED' | 'REJECTED' | 'EXPIRED' | 'CANCELLED' | 'FAILED' | 'VOID';

/**
 * 行状态 + 审批单状态(同样已按惰性过期口径归一)→ 展示状态。「已驳回 / 已过期 / 已撤回 / 执行失败」
 * 只在这里推导,不落库(任务卡第 1 节第 2 条)。没挂上审批单的待批行显示「待批」—— 它在重登时会被作废让位。
 */
export function displayStatusOf(rowStatus: HolderState['status'], approvalStatus: string | null): RegistrationDisplayStatus {
  if (rowStatus === 'CONFIRMED') return 'CONFIRMED';
  if (rowStatus === 'VOID') return 'VOID';
  switch (approvalStatus) {
    case 'REJECTED': return 'REJECTED';
    case 'EXPIRED': return 'EXPIRED';
    case 'CANCELLED': return 'CANCELLED';
    case 'FAILED': return 'FAILED';
    default: return 'PENDING';
  }
}

// ── ④ 窗口合计 ──────────────────────────────────────────────────────────────

/**
 * 窗口 (from, to] 内已生效登记的合计。**判据只有这一份**:状态 = `CONFIRMED`、币种相符、出金时刻落在
 * 左开右闭区间(与 D06 窗口「(前快照时刻, 后快照时刻]」同一开闭)。IO 层
 * (`merchantWithdrawals.confirmedWithdrawalsInWindow`)的库条件只负责缩小取数范围,求和一律过这个函数。
 */
export function sumConfirmedInWindow(
  rows: readonly { status: string; currency: string; withdrawnAt: Date; amountMinor: bigint }[],
  q: { currency: string; from: Date; to: Date },
): bigint {
  let sum = 0n;
  for (const r of rows) {
    if (r.status !== 'CONFIRMED' || r.currency !== q.currency) continue;
    const t = r.withdrawnAt.getTime();
    if (t > q.from.getTime() && t <= q.to.getTime()) sum += r.amountMinor;
  }
  return sum;
}

// ── ⑤ 晚登记:已建的「余额少了」差错单能不能一人关(PO 定 A,D-563)───────────────────

/**
 * 已建 `balance_down` 差错单的窗口里,已生效登记合计能不能「解释」这张单的差额:
 * |登记合计 − 单上差额| ≤ 该窗口容差,且登记合计 > 0。能 → 以「登记为商户出金」关单一人即可;
 * 否则照旧一律复核。任何一项取不到(老单没有窗口 / 容差快照)→ 不能(fail-closed,照旧复核)。
 * `reconExceptionSpec.needsReview` 调它,调用方(`reconExceptions.closeException`)负责取数。
 */
export function withdrawalExplainsDiff(input: {
  confirmedSumMinor: bigint;
  diffMinor: bigint | null;
  toleranceMinor: bigint | null;
}): boolean {
  if (input.diffMinor === null || input.toleranceMinor === null) return false;
  if (input.confirmedSumMinor <= 0n) return false;
  const gap = input.confirmedSumMinor - input.diffMinor;
  return (gap < 0n ? -gap : gap) <= input.toleranceMinor;
}
