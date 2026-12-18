/**
 * 对账差错台 · 判定纯层(T3 第②段,战役「对账优化」)。无 IO、不带 `server-only`——
 * 服务层 `reconExceptions.ts`、以后的页面(T4)、复核闸(T30)都读这一份,不许各自另判一遍。
 *
 * PRD `docs/prd/2026-09-22-reconciliation-system.md` §4.1–§4.4 · §4.6。
 *
 * 本文件装四件事:
 * ① 细类登记表(§4.3)—— 维度 × 细类 → 严重度 / 可否自愈,写入口靠 `reconExceptionKind()` 收窄类型
 * ② 关闭原因登记表(§4.6)—— 原因 → 适用细类 / 证据型 or 判断型 / 有没有凭据来源
 * ③ 状态机(§4.2)—— 10 行迁移表 + 合不合法的判定函数
 * ④ 处理时限 / 升级时刻 / 账龄分档(§4.4)+「证据变了」判据 + 关闭输入校验
 * ⑥ 差额给人看的写法(T41):审批摘要 / 驳回弹窗 / 详情抽屉 / 时间线同一个函数 {@link reconDiffView}
 */
import { DomainError } from './domainError';
import { withdrawalExplainsDiff } from './merchantWithdrawalSpec';
import { ACCOUNT_CURRENCY, CURRENCIES, formatCny, formatUsdCents, fromMinorUnits } from './money';
import { formatBaseUnits } from './fundsMath';

// ── ① 细类登记表(§4.3,PRD 表 14 行、23 个细类码;复合单元格按码拆开各登记一条,
//    好让写入口对**每个会落进 `kind` 列的值**分别收窄类型 —— 与 `RiskFlag.type` /
//    `riskTypeLabels.ts` 同一模式)───────────────────────────────────────────────

export type ReconKindSeverity = 'CRITICAL' | 'NORMAL' | 'AMOUNT_BASED';

export interface ReconKindEntry {
  /** 中文名,给以后的页面用(§4.3 表的「细类」列原文)。 */
  label: string;
  /** 适用维度(§4.3「维度」列);`'ANY'` = 「多数」,不按维度收窄。 */
  dimensions: readonly string[] | 'ANY';
  /** `'AMOUNT_BASED'` 只有 `unidentified_inflow` 一个:按差额金额对门槛升严重,见 `severityOfKind`。 */
  severity: ReconKindSeverity;
  /** 可不可以被系统自愈(§4.2「系统:重核变一致」那一行只放行这里为 true 的)。 */
  selfHealable: boolean;
}

export const KIND_REGISTRY = {
  ours_missing: { label: '对方有我方无', dimensions: ['D01', 'D05'], severity: 'CRITICAL', selfHealable: true },
  // D03(归集验真 MISMATCH,T35 加,PRD 2026-09-25 勘误)加进来——链上核不到 /
  // 交易里没有对应转账,与其余维度下的「我方有对方无」是同一个细类码,严重度/关闭原因表不用另开一份。
  theirs_missing: { label: '我方有对方无', dimensions: ['D01', 'D02', 'D03', 'D05'], severity: 'CRITICAL', selfHealable: true },
  amount_diff: { label: '金额不符', dimensions: 'ANY', severity: 'NORMAL', selfHealable: false },
  field_diff: { label: '字段不符', dimensions: 'ANY', severity: 'NORMAL', selfHealable: false },
  status_diff: { label: '状态不符', dimensions: ['D01', 'D05'], severity: 'NORMAL', selfHealable: true },
  ledger_link_missing: { label: '单据↔凭证断链', dimensions: ['D20'], severity: 'CRITICAL', selfHealable: false },
  unregistered_outflow: { label: '去向不明的转出', dimensions: ['D02', 'D03'], severity: 'CRITICAL', selfHealable: false },
  // 一般;金额 ≥ 人工入账单笔上限升严重(见 severityOfKind)。
  unidentified_inflow: { label: '不明来款', dimensions: ['D01', 'D08'], severity: 'AMOUNT_BASED', selfHealable: false },
  wrong_token: { label: '错币 / 错链', dimensions: ['D01'], severity: 'NORMAL', selfHealable: false },
  reorg: { label: '重组撤销', dimensions: ['D01', 'D02'], severity: 'CRITICAL', selfHealable: false },
  token_frozen: { label: '被发行方冻结', dimensions: ['D04'], severity: 'CRITICAL', selfHealable: false },
  balance_up: { label: '余额异常上升', dimensions: ['D06'], severity: 'CRITICAL', selfHealable: false },
  // PRD 原文「严重 / 严重(v2.2)」——balance_down 与 balance_up 一致,仍是严重:已确认(台账 D-518)。
  balance_down: { label: '余额异常下降', dimensions: ['D06'], severity: 'CRITICAL', selfHealable: false },
  fee_diff: { label: '费率不符', dimensions: ['D21'], severity: 'NORMAL', selfHealable: false },
  recon_unbalanced: { label: '调节表不平', dimensions: ['D22', 'D23'], severity: 'CRITICAL', selfHealable: true },
  suspense: { label: '挂账', dimensions: ['D08'], severity: 'NORMAL', selfHealable: false },
  awaiting_credit: { label: '待到账', dimensions: ['D08'], severity: 'NORMAL', selfHealable: true },
  double_claim: { label: '重复认领', dimensions: ['D08'], severity: 'NORMAL', selfHealable: false },
  // D15「账本自洽」四类严重(PRD 写作「ledger_* 四类」未展开具体码)。命名对齐既有
  // `ledgerAudit`/`ledgerAuditSpec.ts` 自己的四项事实字段(driftedAccounts / unbalancedEntries /
  // crossTenantEntries / duplicateSystemAccountGroups,见 `.claude/rules/money-and-ledger.md`
  // 「账本自洽核对查什么」前四条),不是凭空发明 —— 但这是一次产品判断,需要指挥官确认口径。
  ledger_drifted_account: { label: '缓存余额与分录求和不符', dimensions: ['D15'], severity: 'CRITICAL', selfHealable: false },
  ledger_unbalanced_entry: { label: '凭证借贷不相抵', dimensions: ['D15'], severity: 'CRITICAL', selfHealable: false },
  ledger_cross_tenant_entry: { label: '凭证跨了租户', dimensions: ['D15'], severity: 'CRITICAL', selfHealable: false },
  ledger_duplicate_system_account: { label: '系统账户重复行', dimensions: ['D15'], severity: 'CRITICAL', selfHealable: false },
  // 玩家申诉待核。维度不按 D 码收窄——申诉建单时还不知道最终落在哪个维度,核实后转具体细类。
  player_claim_unverified: { label: '玩家申诉待核', dimensions: 'ANY', severity: 'NORMAL', selfHealable: true },
} as const satisfies Record<string, ReconKindEntry>;

/** 登记过的细类码。写 `ReconException.kind` 的入口都收窄成它。 */
export type ReconExceptionKind = keyof typeof KIND_REGISTRY;

/** 直接写库处取细类码的唯一写法(恒等函数,镜像 `riskTypeLabels.ts` 的 `riskFlagType`)。 */
export function reconExceptionKind<T extends ReconExceptionKind>(kind: T): T {
  return kind;
}

export function isRegisteredKind(kind: string): kind is ReconExceptionKind {
  return Object.prototype.hasOwnProperty.call(KIND_REGISTRY, kind);
}

/**
 * 按登记的细类码取条目,**显式声明返回 `ReconKindEntry`**(不是走字面量索引类型)。
 * `KIND_REGISTRY` 用 `as const satisfies` 声明是为了让每一项在**定义处**被接口校验,
 * 但索引出来的值因此带着逐项不同的字面量子类型(`dimensions` 在有的条目上是
 * `readonly ["D01","D05"]`、在另一条目上是 `readonly ["D04"]`……),`kind` 一旦不是
 * 单个字面量而是整个联合类型,TS 在这些字面量数组类型上会把 `.includes()` 的参数
 * 交集成 `never`。这个函数用返回类型标注把它加宽回接口形状,读侧不用逐处处理。
 */
function kindEntryOf(kind: ReconExceptionKind): ReconKindEntry {
  return KIND_REGISTRY[kind];
}

export class ReconExceptionSpecError extends DomainError {}

/** 严重度:维度 × 细类查表;`unidentified_inflow` 按差额金额与门槛比较,门槛作参数传入。 */
export function severityOfKind(
  kind: string,
  opts: { diffUsdCentsAbs?: bigint; unidentifiedInflowThresholdCents: bigint },
): 'CRITICAL' | 'NORMAL' {
  if (!isRegisteredKind(kind)) throw new ReconExceptionSpecError(`未登记的细类:${kind}`);
  const entry = kindEntryOf(kind);
  if (entry.severity !== 'AMOUNT_BASED') return entry.severity;
  const abs = opts.diffUsdCentsAbs ?? 0n;
  return abs >= opts.unidentifiedInflowThresholdCents ? 'CRITICAL' : 'NORMAL';
}

/** 这个细类允不允许系统自愈(§4.2「系统:重核变一致」那一行的唯一判据)。 */
export function kindSelfHealable(kind: string): boolean {
  return isRegisteredKind(kind) && kindEntryOf(kind).selfHealable;
}

/** 这个维度合不合这个细类(建单时的防呆;不是隔离/资金红线,只挡明显的配错)。 */
export function kindAppliesToDimension(kind: string, dimension: string): boolean {
  if (!isRegisteredKind(kind)) return false;
  const dims = kindEntryOf(kind).dimensions;
  return dims === 'ANY' || dims.includes(dimension);
}

// ── ② 关闭原因登记表(§4.6,PRD 表 12 行)───────────────────────────────────────

export type ReconEvidenceType = 'evidence' | 'judgment';

/**
 * 已经实现凭据核对的证据型原因种类。§4.6 里「本单能核的」只有这四种(任务卡第②段第2条);
 * 其余证据型原因 `evidenceCheckKind` 为 `null` —— 服务层遇到 `null` 一律拒绝关闭并说明原因。
 */
export type EvidenceCheckKind =
  | 'order_credited' // 已补入账:关联订单已入账
  | 'order_reversed' // 已冲正:关联订单已冲正
  | 'withdrawal_disputed_or_settled' // 已转存疑出款处理:提现已存疑或已结单
  | 'recon_match_equal'; // 已人工配对:ReconMatch 存在且两边金额相等

export interface ReconCloseReasonEntry {
  /** 中文名(§4.6 表「关闭原因」列原文)。 */
  label: string;
  /** 适用细类;`'ANY'` = 不按细类收窄(如「确认不追回」)。 */
  appliesToKinds: readonly ReconExceptionKind[] | 'ANY';
  evidenceType: ReconEvidenceType;
  /** 这个原因的了结,现实里动不动钱(§4.6「动钱吗」列)——纯文档字段,差错台自己从不写分录。 */
  movesMoney: boolean;
  /** 这一行会不会真的把单子迁到 `CLOSED`。`false` = 「不明来款・挂账等待」那一行,它只是打标记、
   *  不关单——登记它是为了「§4.6 表 12 行逐条在表里」的完整性,不是给它接一个关闭入口。 */
  closesException: boolean;
  /** 有实现的证据核对就填,没有就是 `null`(服务层遇到 `null` 一律拒绝,§4.6「其余证据型原因暂时
   *  没有凭据来源」)。判断型恒为 `null`。 */
  evidenceCheckKind: EvidenceCheckKind | null;
  /** 「确认无需处理」专属:只限差额为 0 的单子(有差额必须走「确认不追回」)。 */
  requiresZeroDiff?: boolean;
  /**
   * **按细类禁用**(T12a,D-583 / D-586):`appliesToKinds: 'ANY'` 之外再排除的细类。
   * 「确认无需处理」对不明来款 / 错币单一律不许 —— **不看差额**:这两类单背后是一笔真实到账的钱,
   * 本机与测试库里还有没写金额的存量单(差额为空会被当成 0),只按差额判等于留着「一个人把真钱从报表上关掉」的口子。
   */
  notForKinds?: readonly ReconExceptionKind[];
  /**
   * 按细类禁用的**理由**(决定拒绝文案):`'real_money'`(默认)= 真实到账的钱不许一个人关掉(「确认无需处理」);
   * `'phase1_no_refund'` = 一期不做原路退回(D-588,「不明来款 · 已原路退回」)。
   */
  notForKindsBecause?: 'real_money' | 'phase1_no_refund';
  /**
   * 「确认不追回」专属。**T30/D-448 勘误**:`unrecoveredMinor`/`unrecoveredUsdCents` 不再由
   * 调用方传入 —— 服务层在关单那一刻直接取单上此刻的 `diffMinor`/`diffUsdCents`
   * 原样写入(`reconExceptions.ts#applyClose` 的判断型分支 · `applyReviewedClose` 同理)。
   * 差额符号约定见 `OpenOrRecurInput` 文档:**正 = 平台多出,负 = 平台损失**——不追回金额与差额
   * 永远逐分相等,不存在"追回了一部分"这种半吊子状态(那要走别的原因码,不是这一个)。
   * 差额为空或为 0 的单子不许选这个原因(改用「确认无需处理」),见 `validateCloseInput`。
   */
  writesUnrecovered?: boolean;
}

export const CLOSE_REASON_REGISTRY = {
  ALREADY_CREDITED: {
    label: '已补入账',
    appliesToKinds: ['ours_missing', 'status_diff', 'awaiting_credit', 'unidentified_inflow'],
    evidenceType: 'evidence', movesMoney: true, closesException: true, evidenceCheckKind: 'order_credited',
  },
  ALREADY_REVERSED: {
    label: '已冲正',
    appliesToKinds: ['theirs_missing'],
    evidenceType: 'evidence', movesMoney: true, closesException: true, evidenceCheckKind: 'order_reversed',
  },
  MARKED_DISPUTED_PAYOUT: {
    label: '已转存疑出款处理',
    appliesToKinds: ['unregistered_outflow'],
    evidenceType: 'evidence', movesMoney: false, closesException: true, evidenceCheckKind: 'withdrawal_disputed_or_settled',
  },
  MANUALLY_MATCHED: {
    label: '已人工配对',
    // T34(战役「对账优化」)加 `suspense`(挂账·候选匹配·多对一,PRD 第 653 行)——
    // T5 产出的挂账差错单就是这个细类,本卡是它的主要落点。
    appliesToKinds: ['ours_missing', 'theirs_missing', 'unidentified_inflow', 'suspense'],
    evidenceType: 'evidence', movesMoney: false, closesException: true, evidenceCheckKind: 'recon_match_equal',
  },
  // 「确认不追回」的不追回金额 = 关单那一刻单上的差额(服务端取,调用方不传,见
  // `writesUnrecovered` 字段说明);差额为空 / 为 0 的单子拒绝选这个原因。
  CONFIRMED_UNRECOVERABLE: {
    label: '确认不追回',
    appliesToKinds: 'ANY',
    evidenceType: 'judgment', movesMoney: false, closesException: true, evidenceCheckKind: null,
    writesUnrecovered: true,
  },
  REFUNDED_TO_SENDER: {
    label: '不明来款 · 已原路退回',
    appliesToKinds: ['unidentified_inflow', 'wrong_token'],
    evidenceType: 'evidence', movesMoney: true, closesException: true, evidenceCheckKind: null, // 暂无凭据来源(T3 明确不做)
    // **一期不做原路退回(D-588,T12a)**:它适用的两个细类都按细类禁用 —— 下拉不列、服务端拒绝并指路认领 / 挂账 / 确认不追回。
    // 原先它留在下拉里,但证据型且没有凭据来源,选了一律被拒,是个永远走不通的选项。
    // **登记项本身保留**:二期做退回时接上凭据来源,删掉这两行即可。
    notForKinds: ['unidentified_inflow', 'wrong_token'],
    notForKindsBecause: 'phase1_no_refund',
  },
  PARKED_AWAITING: {
    label: '不明来款 · 挂账等待',
    appliesToKinds: ['unidentified_inflow'],
    evidenceType: 'judgment', movesMoney: false, closesException: false, evidenceCheckKind: null, // 不是关闭动作,见上方字段注释
  },
  REGISTERED_INTERNAL_TRANSFER: {
    label: '登记为内部划转',
    appliesToKinds: ['unregistered_outflow'],
    evidenceType: 'evidence', movesMoney: false, closesException: true, evidenceCheckKind: null, // 暂无凭据来源(读资金托管登记,T3 明确不做)
  },
  REGISTERED_MERCHANT_WITHDRAWAL: {
    label: '登记为商户出金',
    appliesToKinds: ['balance_down'],
    evidenceType: 'judgment', movesMoney: false, closesException: true, evidenceCheckKind: null,
  },
  CHANNEL_REQUERY_MATCHED: {
    label: '已向通道反查一致',
    appliesToKinds: ['amount_diff', 'field_diff', 'status_diff'], // D05 维度下的可比对细类
    evidenceType: 'evidence', movesMoney: false, closesException: true, evidenceCheckKind: null, // 暂无凭据来源(读反查结果表,T3 明确不做)
  },
  ESCALATED_TO_TECH: {
    label: '已转技术处理',
    appliesToKinds: 'ANY',
    evidenceType: 'judgment', movesMoney: false, closesException: true, evidenceCheckKind: null,
  },
  CONFIRMED_NO_ACTION: {
    label: '确认无需处理',
    appliesToKinds: 'ANY',
    evidenceType: 'judgment', movesMoney: false, closesException: true, evidenceCheckKind: null,
    requiresZeroDiff: true,
    notForKinds: ['unidentified_inflow', 'wrong_token'],
  },
} as const satisfies Record<string, ReconCloseReasonEntry>;

/** 登记过的关闭原因码。写入口都收窄成它。 */
export type ReconCloseReasonCode = keyof typeof CLOSE_REASON_REGISTRY;

export function reconCloseReason<T extends ReconCloseReasonCode>(reason: T): T {
  return reason;
}

export function isRegisteredCloseReason(reason: string): reason is ReconCloseReasonCode {
  return Object.prototype.hasOwnProperty.call(CLOSE_REASON_REGISTRY, reason);
}

/** 同 `kindEntryOf` 的理由:把字面量子类型加宽回接口形状,读侧不用逐处处理。 */
export function closeReasonEntryOf(reason: ReconCloseReasonCode): ReconCloseReasonEntry {
  return CLOSE_REASON_REGISTRY[reason];
}

/** 这个关闭原因适不适用这个细类。 */
export function closeReasonAppliesToKind(reason: ReconCloseReasonCode, kind: string): boolean {
  const entry = closeReasonEntryOf(reason);
  if (closeReasonExcludesKind(reason, kind)) return false;
  const applies = entry.appliesToKinds;
  return applies === 'ANY' || applies.includes(kind as ReconExceptionKind);
}

/** 这个关闭原因是不是**按细类禁用**了这张单(`notForKinds`,T12a)。页面过滤与服务端校验读同一份。 */
export function closeReasonExcludesKind(reason: ReconCloseReasonCode, kind: string): boolean {
  return (closeReasonEntryOf(reason).notForKinds ?? []).includes(kind as ReconExceptionKind);
}

// ── ③ 状态机(§4.2,PRD 表 10 行)───────────────────────────────────────────────

export type ReconExceptionStatusCode = 'OPEN' | 'CLAIMED' | 'PENDING_REVIEW' | 'CLOSED' | 'AUTO_CLEARED';

/**
 * 「未关闭」= 还要有人管的三个状态。差错台「超期 / 不明来款」两个视图(`reconExceptionList.viewWhere`)
 * 与法币渠道对账页的「未关闭差错单数」(T11b)共用这一份,不各写一个数组。
 */
export const UNCLOSED_RECON_EXCEPTION_STATUSES = ['OPEN', 'CLAIMED', 'PENDING_REVIEW'] as const satisfies readonly ReconExceptionStatusCode[];

/** 动作名(§4.2「留痕」列去掉 `recon.exception.` 前缀)。写审计 action 时拼回前缀。 */
export type ReconTransitionAction =
  | 'opened' | 'claimed' | 'released' | 'reassigned' | 'closed'
  | 'review_requested' | 'review_rejected' | 'autocleared' | 'reopened';

interface TransitionRule {
  /** 空数组 = 建单(没有来源状态)。 */
  from: readonly ReconExceptionStatusCode[];
  to: ReconExceptionStatusCode;
  action: ReconTransitionAction;
}

/** §4.2 状态机全表,逐行对应 PRD 表格的 10 行。 */
export const TRANSITIONS: readonly TransitionRule[] = [
  { from: [], to: 'OPEN', action: 'opened' },
  { from: ['OPEN'], to: 'CLAIMED', action: 'claimed' },
  { from: ['CLAIMED'], to: 'OPEN', action: 'released' },
  { from: ['CLAIMED'], to: 'CLAIMED', action: 'reassigned' },
  { from: ['OPEN', 'CLAIMED'], to: 'CLOSED', action: 'closed' },
  { from: ['OPEN', 'CLAIMED'], to: 'PENDING_REVIEW', action: 'review_requested' },
  { from: ['PENDING_REVIEW'], to: 'CLOSED', action: 'closed' },
  { from: ['PENDING_REVIEW'], to: 'CLAIMED', action: 'review_rejected' },
  { from: ['OPEN', 'CLAIMED'], to: 'AUTO_CLEARED', action: 'autocleared' },
  { from: ['CLOSED', 'AUTO_CLEARED'], to: 'OPEN', action: 'reopened' },
] as const;

/** 这一步迁移合不合法(§4.2 表外的一律拒绝,包括「已关闭→处理中」「待处理→待复核经普通关闭入口」这类)。 */
export function isValidTransition(
  from: ReconExceptionStatusCode | null,
  to: ReconExceptionStatusCode,
  action: ReconTransitionAction,
): boolean {
  return TRANSITIONS.some((r) => r.action === action && r.to === to
    && (from === null ? r.from.length === 0 : r.from.includes(from)));
}

// ── ③′ 不明来款挂账(T12a,§4.6.1「挂账等待」· D-586)──────────────────────────────
//
// 挂账 = 在单上打 `parkedSince` 标记,**不改状态**(仍是待处理 / 处理中),账龄照算;满 90 天由升级任务
// 升为严重(`reconExceptionEscalate.promoteStaleParkedExceptions`)。挂着账的单可以**直接**认领 / 确认不追回,
// 处置成功时同一事务清掉标记(`reconExceptions.applyClose`)—— 「取消挂账」只给挂错了的时候用。
// 满 90 天后**照常认领,规则与 90 天前完全一样**(PO 定,D-586):这里不写任何「满 90 天后禁止 X」的判定。

/** 能挂账的细类。法币无主行走 `suspense`,不在此列(T12a 明确不做)。 */
export const PARKABLE_KINDS = ['unidentified_inflow'] as const satisfies readonly ReconExceptionKind[];
/** 挂账满这么多天升为严重(§4.6.1,PRD 第 56 行)。 */
export const PARKED_ESCALATE_DAYS = 90;

/**
 * 挂账 / 取消挂账此刻允不允许。返回 `null` = 放行;否则是给运营看的拒绝原因。
 * 只许 `OPEN` / `CLAIMED`(待复核 / 已关闭 / 已自愈的单挂账没有意义)· 只许不明来款 · 不许重复挂 / 取消没挂的。
 */
export function parkRefusal(
  row: { kind: string; status: string; parkedSince: Date | string | null },
  action: 'park' | 'unpark',
): string | null {
  if (!(PARKABLE_KINDS as readonly string[]).includes(row.kind)) return '只有「不明来款」单可以挂账';
  if (row.status !== 'OPEN' && row.status !== 'CLAIMED') {
    return row.status === 'PENDING_REVIEW'
      ? '这张单已提交复核,复核结果出来前不能挂账 / 取消挂账'
      : '这张单已经结束(已关闭 / 已自愈),不能挂账 / 取消挂账';
  }
  if (action === 'park' && row.parkedSince) return '这张单已经在挂账中';
  if (action === 'unpark' && !row.parkedSince) return '这张单没有挂账,不需要取消';
  return null;
}

// ── ④ 处理时限 / 升级 / 账龄(§4.4)───────────────────────────────────────────

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;
export const CRITICAL_LIMIT_MS = 24 * HOUR_MS; // 严重:24 小时
export const NORMAL_LIMIT_MS = 3 * DAY_MS; // 一般:3 天
// 来源为客服代建(SUPPORT)的 12 小时——PRD 原写「玩家申诉 12 小时,玩家在等」;
// 申诉入口撤销后,客服代玩家建的单同样是玩家在等,指挥官定按此口径(D-440)。
export const SUPPORT_LIMIT_MS = 12 * HOUR_MS;

/** 处理时限(§4.4 固定值):来源为 SUPPORT 一律 12 小时,其余按严重度。 */
export function processingLimitMs(params: {
  severity: 'CRITICAL' | 'NORMAL';
  source: 'SYSTEM' | 'SUPPORT' | 'MANUAL';
}): number {
  if (params.source === 'SUPPORT') return SUPPORT_LIMIT_MS;
  return params.severity === 'CRITICAL' ? CRITICAL_LIMIT_MS : NORMAL_LIMIT_MS;
}

/** 升级 1 = 到 `dueAt`。 */
export function dueAtFrom(openedAt: Date, params: { severity: 'CRITICAL' | 'NORMAL'; source: 'SYSTEM' | 'SUPPORT' | 'MANUAL' }): Date {
  return new Date(openedAt.getTime() + processingLimitMs(params));
}

/** 升级 2 = `dueAt` 之后再过 2 倍时限(即 openedAt + 3×时限)。 */
export function escalation2AtFrom(openedAt: Date, params: { severity: 'CRITICAL' | 'NORMAL'; source: 'SYSTEM' | 'SUPPORT' | 'MANUAL' }): Date {
  const limit = processingLimitMs(params);
  return new Date(openedAt.getTime() + limit + 2 * limit);
}

export type ReconAgeBracket = 'WITHIN_1D' | 'D1_3' | 'D3_7' | 'OVER_7D';

/** 账龄分档展示:1 天内 / 1–3 天 / 3–7 天 / 7 天以上。 */
export function ageBracket(openedAt: Date, now: Date): ReconAgeBracket {
  const days = (now.getTime() - openedAt.getTime()) / DAY_MS;
  if (days < 1) return 'WITHIN_1D';
  if (days < 3) return 'D1_3';
  if (days < 7) return 'D3_7';
  return 'OVER_7D';
}

// ── 「证据变了」判据(建单/复现用)────────────────────────────────────────────

export interface ReconDiffSnapshot {
  diffMinor: bigint | null;
  diffUsdCents: bigint | null;
  diffUnit: string | null;
}

/**
 * 只看差额三字段 + 调用方可选传入的 `evidenceKey`;**不许**拿整份快照(`oursSnapshot`/
 * `theirsSnapshot`)比较——快照里有时间戳,会每轮都判成变了,单子永远在重开(任务卡明文禁止)。
 */
export function evidenceChanged(
  prev: ReconDiffSnapshot,
  next: ReconDiffSnapshot,
  opts?: { prevEvidenceKey?: string | null; nextEvidenceKey?: string | null },
): boolean {
  if (opts && opts.prevEvidenceKey !== opts.nextEvidenceKey) return true;
  return prev.diffMinor !== next.diffMinor
    || prev.diffUsdCents !== next.diffUsdCents
    || prev.diffUnit !== next.diffUnit;
}

// ── ⑤ 复核闸判定(T30,§4.2 判断型关闭 + 登记为商户出金 + 不明来款退回 + 人工配对)────────────

export interface ReconReviewInput {
  reason: ReconCloseReasonCode;
  /** 单上此刻的严重度(已按 `severityOfKind` 定好,这里不重算)。 */
  severity: 'CRITICAL' | 'NORMAL';
  /** 关单那一刻的差额绝对值(USD 分);没有差额传 0n。 */
  diffUsdCentsAbs: bigint;
  /** 差错复核门槛(USD 分),取值来自 `fundsGateValues.reconReviewThresholdCentsFromConfig`。 */
  thresholdCents: bigint;
  /** 仅 `MANUALLY_MATCHED` 用:同一外部项 / 同一差错单累计配对金额绝对值(USD 分)。
   *  写入口是 T5,这里只接判定 —— 其余原因不传(按 0 处理)。 */
  matchedCumulativeUsdCentsAbs?: bigint;
  /**
   * 仅 `REGISTERED_MERCHANT_WITHDRAWAL` 用(T10e 晚登记,PO 定 A,D-563):这张单窗口内**已生效**的商户出金
   * 登记合计(调用方按单上的窗口与通道读登记表取数,纯函数不碰库)+ 单上差额与该窗口容差(通道币种最小单位)。
   * 不传 / 任一项取不到 → 照旧一律复核(fail-closed)。
   */
  merchantWithdrawal?: { confirmedSumMinor: bigint; diffMinor: bigint | null; toleranceMinor: bigint | null };
}

/**
 * 这次关单要不要第二个人批准(§4.2「待复核」那一行)。**只回答「要不要」,不碰库、不提交审批**——
 * 调用方是 `reconExceptions.closeException`(判断型分支)与将来的 T5 / T12。
 *
 * 分支(D-447 指挥官定,任务卡第②段第2条):
 *  · `REGISTERED_MERCHANT_WITHDRAWAL`(登记为商户出金)→ 一律要,**除一种情形**(T10e 晚登记,PO 定 A,D-563):
 *    该窗口内已生效的商户出金登记合计与单上差额之差 ≤ 该窗口容差 → 一人即可(登记本身已经过第二人批准,
 *    关单只是把已批准的事实对上;合计对不上 / 没有登记 / 取不到窗口 → 照旧一律要);
 *  · `REFUNDED_TO_SENDER`(不明来款退回)→ 一律要(退回动作本身是 T12,这里只给判定);
 *  · `MANUALLY_MATCHED`(人工配对)→ 累计配对金额 ≥ 门槛才要(配对写入口是 T5);
 *  · `CONFIRMED_UNRECOVERABLE` / `CONFIRMED_NO_ACTION` / `ESCALATED_TO_TECH`
 *    (确认不追回 · 确认无需处理 · 转技术)→ 严重单 **或** 差额 ≥ 门槛才要;
 *  · 其余(已实现凭据核对的证据型原因,或不是关闭动作)→ 一人即可,不经这个函数把关
 *    (它们走 `checkEvidence` 当场核,不在判断型分支里调用本函数)。
 */
export function needsReview(input: ReconReviewInput): boolean {
  switch (input.reason) {
    case 'REGISTERED_MERCHANT_WITHDRAWAL':
      return !(input.merchantWithdrawal && withdrawalExplainsDiff(input.merchantWithdrawal));
    case 'REFUNDED_TO_SENDER':
      return true;
    case 'MANUALLY_MATCHED':
      return (input.matchedCumulativeUsdCentsAbs ?? 0n) >= input.thresholdCents;
    case 'CONFIRMED_UNRECOVERABLE':
    case 'CONFIRMED_NO_ACTION':
    case 'ESCALATED_TO_TECH':
      return input.severity === 'CRITICAL' || input.diffUsdCentsAbs >= input.thresholdCents;
    default:
      return false;
  }
}

/**
 * 日终确认 / 月结要不要双人(§4.2 末条)。审批闸总开关开着 → 双人;关着 → 允许一人
 * (照顾单人运营租户)。**本单只建并测,二期 T22 调用** —— 参数只收一个布尔,
 * 不在这个纯层里 import `approvalSpec.ts`(避免这份文件长出不必要的依赖)。
 */
export function dayCloseRequiresSecondPerson(approvalConfig: { enabled: boolean }): boolean {
  return approvalConfig.enabled;
}

/**
 * 差错单差额的指纹(T30):复核期间差额变了 → 审批作废,同一份判据给提交时存一份、
 * 批准时现算一份比对(`approvalActions.ts` 的 `recon.exceptionClose.currentFingerprint`
 * 与 `reconCloseReview.ts` 提交时共用,不各自另算一遍)。
 */
export function reconExceptionDiffFingerprint(d: ReconDiffSnapshot): string {
  return `${d.diffMinor ?? 'null'}:${d.diffUsdCents ?? 'null'}:${d.diffUnit ?? 'null'}`;
}

// ── 人工配对(T34)凭据核对的纯判据 ────────────────────────────────────────────

export interface ManualMatchRecord {
  oursAmountMinor: bigint;
  theirsAmountMinor: bigint;
  /** 这条配对(不等)是否已经有一张 `amount_diff` 差错单挂着它(快照 `_matchId` 指向它)。
   *  相等的配对不看这个字段。 */
  hasLinkedDiffException: boolean;
}

/**
 * 「已人工配对」的凭据核对(T34):**合计**我方 = **合计**对方 → 过;合计不等时,
 * 每一条不等的配对都必须有对应的 `amount_diff` 单已开出 → 过;否则拒,原因可读。
 * 查库(配对记录、有没有挂着的差额单)由服务层做,这里只判定。
 */
export function manualMatchEvidenceOk(matches: readonly ManualMatchRecord[]): { ok: true } | { ok: false; reason: string } {
  if (matches.length === 0) return { ok: false, reason: '还没有配对记录(ReconMatch)' };
  const oursSum = matches.reduce((s, m) => s + m.oursAmountMinor, 0n);
  const theirsSum = matches.reduce((s, m) => s + m.theirsAmountMinor, 0n);
  if (oursSum === theirsSum) return { ok: true };
  const unlinked = matches.filter((m) => m.oursAmountMinor !== m.theirsAmountMinor && !m.hasLinkedDiffException);
  if (unlinked.length > 0) {
    return {
      ok: false,
      reason: `配对合计不相等(我方 ${oursSum} / 对方 ${theirsSum}),且有 ${unlinked.length} 条不等的配对没有对应的差额单`,
    };
  }
  return { ok: true };
}

// ── 关闭输入校验 ──────────────────────────────────────────────────────────────

export interface ReconCloseInput {
  reason: string;
  note: string;
  /** 关单那一刻单上的差额(用于「确认无需处理」只限差额为 0、「确认不追回」只限差额非零的校验)。
   *  **T30/D-448 勘误**:不追回金额不再是入参——`unrecoveredMinor`/`unrecoveredUsdCents` 已从本
   *  接口删除,服务层直接取这个字段(与 `ReconException.diffMinor` 同一个值)原样写进不追回金额。 */
  diffMinor: bigint | null;
}

export type ReconCloseValidation = { ok: true; reason: ReconCloseReasonCode } | { ok: false; error: string };

/**
 * 关闭输入的纯校验(不碰库):原因是否登记过 · 是不是真正的关闭动作 · 适不适用这张单的细类 ·
 * 说明是否必填 · 「确认无需处理」是否差额为 0 · 「确认不追回」是否差额非空非零(D-448:
 * 不追回金额 = 单上差额,差额为空/为 0 就没有可写的金额,拒绝并指向「确认无需处理」)。
 * 证据核对(读订单/提现/ReconMatch)不在这里——那要碰库,归服务层。
 */
export function validateCloseInput(kind: string, input: ReconCloseInput): ReconCloseValidation {
  if (!isRegisteredCloseReason(input.reason)) return { ok: false, error: `未登记的关闭原因:${input.reason}` };
  const reg = closeReasonEntryOf(input.reason);
  if (!reg.closesException) return { ok: false, error: `「${reg.label}」不是关闭动作,不许经关闭入口提交` };
  if (closeReasonExcludesKind(input.reason, kind)) {
    const kindLabel = isRegisteredKind(kind) ? kindEntryOf(kind).label : kind;
    if (reg.notForKindsBecause === 'phase1_no_refund') {
      return {
        ok: false,
        error: `一期不做原路退回(D-588),「${kindLabel}」单不能选「${reg.label}」:`
          + (kind === 'unidentified_inflow' ? '请认领给玩家 / 挂账 / 确认不追回' : '请确认不追回(按门槛进复核)'),
      };
    }
    return {
      ok: false,
      error: `「${reg.label}」不能用于「${kindLabel}」单:这是一笔真实到账的钱,不能由一个人直接从报表上关掉。`
        + (kind === 'unidentified_inflow' ? '查得到是谁的,用「不明来款处置」认领给玩家,查不到先挂账;' : '')
        + '确实追不回的用「确认不追回」(按门槛进复核)',
    };
  }
  if (!closeReasonAppliesToKind(input.reason, kind)) {
    return { ok: false, error: `「${reg.label}」不适用于这张单的细类` };
  }
  if (!input.note || !input.note.trim()) return { ok: false, error: '请填写关闭说明' };
  if (reg.requiresZeroDiff && (input.diffMinor ?? 0n) !== 0n) {
    return { ok: false, error: '「确认无需处理」只适用于差额为 0 的单子,有差额的请用「确认不追回」' };
  }
  if (reg.writesUnrecovered && (input.diffMinor === null || input.diffMinor === 0n)) {
    // T12a:「确认无需处理」对这个细类已禁用 —— 再指过去就是死路。没金额的只可能是 T12a 之前建的老单。
    if (closeReasonExcludesKind('CONFIRMED_NO_ACTION', kind)) {
      return { ok: false, error: '这张单没有记金额(补金额之前建的老单),不能「确认不追回」:查得到是谁的认领给玩家,查不到先挂账' };
    }
    return { ok: false, error: '「确认不追回」不适用于差额为空或为 0 的单子,请改用「确认无需处理」' };
  }
  return { ok: true, reason: input.reason };
}

// ── ⑥ 差额给人看的写法(T41,走查前修复第 2 条)──────────────────────────────────────
//
// 此前审批摘要、驳回弹窗、详情抽屉旁注、「差额变了」时间线都把 `diffMinor` 原样拼上 `diffUnit`:
// 美元口径的 -12600 分显示成「-12600 USD」(差 100 倍),审批人正是按这句批的。
// 现在凡是给人看的差额只有这一个函数:美元一格取 `diffUsdCents`(与差错台列表 / 详情主金额同一字段),
// 原币种一格按该币种的小数位换算 —— **不许出现裸的最小单位整数**,换算不了就不显示(原始数只在「技术详情」里)。

/**
 * 差额原币种的小数位。
 *  · `diffUnit` 是 `money.ts` 登记的法币(USD / CNY)→ 取那里的记账刻度(法币的最小单位就是记账刻度);
 *  · 其余(代币符号、合约地址)的 `diffMinor` 是**链上最小单位**,小数位随链、随币不同(USDT 在 TRON / 以太坊是 6、DAI 是 18),
 *    **不能**拿 `money.ts` 的记账刻度(那是 8)—— 只认单上链上事实快照自带的 `decimals`(D01 观测归一后的事实都带);
 *  · 取不到 → `null`(原币种一格不显示,不猜)。
 */
export function reconDiffDecimalsOf(d: { diffUnit: string | null; theirsSnapshot?: unknown }): number | null {
  if (d.diffUnit && CURRENCIES[d.diffUnit]?.kind === 'fiat') return CURRENCIES[d.diffUnit].decimals;
  const s = d.theirsSnapshot;
  if (s && typeof s === 'object' && !Array.isArray(s)) {
    const v = (s as Record<string, unknown>).decimals;
    if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 36) return v;
  }
  return null;
}

export interface ReconDiffView {
  /** 美元口径(`diffUsdCents`,如 `-$126.00`);单上没有美元金额 = `null`。 */
  usd: string | null;
  /** 原币种(按小数位换算后,带单位);与美元是同一个数(结算币本身)或换算不了 = `null`。 */
  original: string | null;
  /** 一句话写法:`-$126.00` / `-$126.00(原币种 -¥900.00)` / `-1.5 USDT` / `(无差额)`。 */
  text: string;
}

type MinorLike = bigint | string | null | undefined;
const bigOrNull = (v: MinorLike): bigint | null => {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'bigint') return v;
  return /^-?\d+$/.test(v) ? BigInt(v) : null;
};

/** 差额的人看写法。换算只用 `money.ts`(美元 / 法币)与 `fundsMath.formatBaseUnits`(链上最小单位)既有函数。 */
export function reconDiffView(d: { diffMinor: MinorLike; diffUsdCents: MinorLike; diffUnit: string | null; decimals: number | null }): ReconDiffView {
  const minor = bigOrNull(d.diffMinor);
  const usdCents = bigOrNull(d.diffUsdCents);
  const usd = usdCents === null ? null : formatUsdCents(usdCents);
  let original: string | null = null;
  if (minor !== null && d.diffUnit) {
    if (d.diffUnit === ACCOUNT_CURRENCY) {
      original = usd !== null && usdCents === minor ? null : formatUsdCents(minor);
    } else if (CURRENCIES[d.diffUnit]?.kind === 'fiat') {
      const human = fromMinorUnits(minor, d.diffUnit);
      original = d.diffUnit === 'CNY' ? formatCny(human) : `${human} ${d.diffUnit}`;
    } else if (d.decimals !== null) {
      const abs = formatBaseUnits(minor < 0n ? -minor : minor, d.decimals);
      original = `${minor < 0n ? '-' : ''}${abs} ${d.diffUnit}`;
    }
  }
  if (minor === null && usd === null) return { usd: null, original: null, text: '(无差额)' };
  if (usd !== null && original !== null) return { usd, original, text: `${usd}(原币种 ${original})` };
  if (usd !== null) return { usd, original: null, text: usd };
  if (original !== null) return { usd: null, original, text: original };
  return { usd: null, original: null, text: '(金额换算不了:单位或精度未知,原始数见「技术详情」)' };
}
