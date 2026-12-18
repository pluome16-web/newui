import { txHashVariants, MIN_TX_HASH_LEN } from './manualDepositSpec';
import { KIND_REGISTRY } from './reconExceptionSpec';
import { exceptionsDeepLinkHref } from './reconExceptionDeepLinkSpec';
import { auditActionLabel } from './auditActionLabels';
import { permissionLabel } from './permissions';

/**
 * **资金追踪 · 纯层**(战役「对账优化」T19a,PRD `docs/prd/2026-09-22-reconciliation-system.md` §5.1 T9 · §4.5;
 * 台账 D-597 / D-598)。无 IO、不带 `server-only`,页面(客户端)也引它的类型与取值表。
 *
 * 读层 `fundsTrace.ts` 只负责取数;**搜什么、节点长什么样、谁看得到哪些字段、归集怎么推断、没有链上观测时说什么、
 * 节点链到哪页**全在这里,各有单测。
 *
 * 四条口径:
 * ① 哈希匹配**与人工入账判重同一个归一函数** `txHashVariants`(去首尾空白 + 原样 / 小写两种写法)——
 *    同一笔转账换个大小写贴进来仍命中,不在这里另写一份 `.toLowerCase()`。
 *    充值订单页的搜索(`adminDepositList` 的 `q`,子串 `contains`)**不改**,见 T19a 回报偏离第 1 条。
 * ② **可见字段是白名单**:每类节点的「明细」只从 `TRACE_VISIBLE_FIELDS` 里列的列取值,
 *    其余(审计的操作员邮箱与 IP、单据 `metadata` 里的人为确认内容与风控痕迹、差错单评论与附件)一律不出这一层。
 *    这一页给持 `deposits.view` 的客服看,与充值订单页同范围(玩家名 / 地址 / 哈希 / 金额)。
 * ③ 归集记录(`SweepRecord`)没有订单外键 → **按同一充值地址 + 入账之后最近一次归集推断**,节点标「推断」。
 * ④ 节点链接**只给有权限打开的人**:点进去会被弹回首页的链接比没有链接更糟(`admin-design.md` 待办条同一口径),
 *    没权限的写明缺哪个权限。
 */

// ── 查询 ──────────────────────────────────────────────────────────────────

export const TRACE_QUERY_TYPES = ['hash', 'order', 'player', 'address'] as const;
export type TraceQueryType = (typeof TRACE_QUERY_TYPES)[number];

export const TRACE_TYPE_LABELS: Readonly<Record<TraceQueryType, string>> = {
  hash: '链上哈希', order: '订单号', player: '玩家', address: '地址',
};

/** 搜索框的提示语:每种查法认什么。 */
export const TRACE_TYPE_HINTS: Readonly<Record<TraceQueryType, string>> = {
  hash: '充值 / 提现 / 归集的链上交易哈希,大小写不限',
  order: '充值单号、SGPay 单号或提现单号(完整单号)',
  player: '玩家用户名(完整)或玩家 id',
  address: '充值地址、提现收款地址或归集转出地址(完整地址)',
};

export const TRACE_PAGE_PATH = '/admin/reconciliation/trace';

/** 输入上限:再长就不是哈希 / 单号 / 地址了,直接拒,不拿去查库。 */
export const TRACE_QUERY_MAX_LEN = 200;

export type ParsedTraceQuery =
  | { ok: true; type: 'hash'; q: string; hashes: string[] }
  | { ok: true; type: 'order'; q: string }
  | { ok: true; type: 'player'; q: string }
  | { ok: true; type: 'address'; q: string; caseInsensitive: boolean }
  | { ok: false; reason: string };

export function isTraceQueryType(v: unknown): v is TraceQueryType {
  return typeof v === 'string' && (TRACE_QUERY_TYPES as readonly string[]).includes(v);
}

/** EVM 地址 / 哈希都是 `0x` 开头的十六进制,大小写不改变含义;TRON 地址是 base58,大小写敏感。 */
function isHexPrefixed(s: string): boolean {
  return /^0x/i.test(s);
}

/**
 * 查询参数 → 归一后的查询。拒绝时 `reason` 是给运营看的一句话。
 * 哈希:走 `txHashVariants`(原样 + 小写),与人工入账判重同一份。
 * 地址:`0x` 开头按不区分大小写匹配(EVM),其余原样(TRON base58 转小写就不是同一个地址了)。
 */
export function parseTraceQuery(type: unknown, raw: unknown): ParsedTraceQuery {
  if (!isTraceQueryType(type)) return { ok: false, reason: '查询类型只能是:链上哈希 / 订单号 / 玩家 / 地址' };
  const q = typeof raw === 'string' ? raw.trim() : '';
  if (!q) return { ok: false, reason: `请输入要查的${TRACE_TYPE_LABELS[type]}` };
  if (q.length > TRACE_QUERY_MAX_LEN) return { ok: false, reason: `输入太长(超过 ${TRACE_QUERY_MAX_LEN} 个字符),请核对是不是贴错了` };
  if (type === 'hash') {
    if (q.length < MIN_TX_HASH_LEN) return { ok: false, reason: `哈希太短(至少 ${MIN_TX_HASH_LEN} 个字符),请贴完整的交易哈希` };
    return { ok: true, type, q, hashes: txHashVariants(q) };
  }
  if (type === 'address') return { ok: true, type, q, caseInsensitive: isHexPrefixed(q) };
  return type === 'order' ? { ok: true, type, q } : { ok: true, type, q };
}

/** 页面深链 `/admin/reconciliation/trace?type=&q=`(D-599:下一张卡的调节表逐项链到这里)。拼与读同一份。 */
export function traceHref(p: { type: TraceQueryType; q: string }): string {
  const s = new URLSearchParams({ type: p.type, q: p.q }).toString();
  return `${TRACE_PAGE_PATH}?${s}`;
}

function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

/** 页面 `searchParams` → 打开即查的初始查询;参数缺失或不合法 = `null`(页面照常显示空搜索框,不报错)。 */
export function traceDeepLinkQuery(sp: Record<string, string | string[] | undefined>): { type: TraceQueryType; q: string } | null {
  const parsed = parseTraceQuery(first(sp.type), first(sp.q));
  return parsed.ok ? { type: parsed.type, q: parsed.q } : null;
}

// ── 节点 ──────────────────────────────────────────────────────────────────

export const TRACE_NODE_KINDS = [
  'deposit_order', 'chain_observation', 'chain_observation_missing', 'journal', 'sweep', 'withdrawal', 'payout', 'exception', 'audit',
] as const;
export type TraceNodeKind = (typeof TRACE_NODE_KINDS)[number];

/** 同一时刻的节点按这个先后排(下单 → 链上 → 凭证 → 归集 → 提现 → 出款 → 差错 → 审计)。 */
const KIND_ORDER: Readonly<Record<TraceNodeKind, number>> = {
  deposit_order: 0, chain_observation: 1, chain_observation_missing: 2, journal: 3, sweep: 4,
  withdrawal: 5, payout: 6, exception: 7, audit: 8,
};

/** 状态由哪张状态表解释 —— 页面按它选 `StatusTag` 的键(注册表在 `components/admin`,这里不拼键名)。 */
export type TraceStatusDomain = 'deposit' | 'withdrawal' | 'payout' | 'exception' | 'sweep';

export interface TraceNodeStatus {
  /** `null` = 这类节点没有状态枚举,页面照 `text` 显示一个灰标签。 */
  domain: TraceStatusDomain | null;
  value: string;
  text: string;
}

export interface TraceNodeLink {
  href: string;
  label: string;
}

export interface TraceNode {
  /** `<类别>:<来源行 id>`,全表唯一(同一行被两条路径找到只出现一次)。 */
  key: string;
  /** 节点时刻(ISO)。 */
  at: string;
  kind: TraceNodeKind;
  /** 环节(人话)。 */
  stage: string;
  status: TraceNodeStatus;
  /** 美元分(字符串);没有美元金额的节点为 `null`。 */
  usdCents: string | null;
  /** 单号 / 哈希(运营拿去别的页搜的那个值)。 */
  ref: string;
  /** 一句话说明。 */
  detail: string;
  /** 是否推断(归集节点:无订单外键,按地址 + 时间先后推出来的)。 */
  inferred: boolean;
  link: TraceNodeLink | null;
  /** 没有链接时说明为什么(缺哪个权限);有链接时为落地后怎么找到这一行的提示,可空。 */
  linkNote: string | null;
  /** 明细(只含白名单字段,见 `TRACE_VISIBLE_FIELDS`)。 */
  facts: Record<string, string | null>;
}

/**
 * **可见字段白名单** —— 每类来源行只有这些列会进节点的「明细」。
 * 刻意不列:`AuditLog.actorLabel`(操作员邮箱)/ `ip` / `metadata` · 各单据的 `metadata`
 * (人工确认原因、审批确认内容、风控复核痕迹都在里面)· 差错单的 `oursSnapshot` / `theirsSnapshot` /
 * `closeNote` / `reviewApprovalId` / `notes`。
 */
export const TRACE_VISIBLE_FIELDS = {
  deposit_order: ['id', 'method', 'channel', 'status', 'reconStatus', 'requestedCurrency', 'requestedAmount', 'creditedUsdCents', 'network', 'address', 'txHash', 'logIndex', 'confirmations', 'payerRef', 'createdAt', 'creditedAt', 'settledAt'],
  chain_observation: ['factKey', 'dimension', 'windowDate', 'sourceKind', 'observedAt'],
  journal: ['id', 'type', 'createdAt'],
  sweep: ['id', 'network', 'fromAddress', 'toAddress', 'txHash', 'usdCents', 'status', 'createdAt'],
  withdrawal: ['id', 'status', 'payoutStatus', 'amount', 'currency', 'network', 'toAddress', 'txHash', 'createdAt', 'updatedAt'],
  exception: ['id', 'dimension', 'kind', 'status', 'severity', 'source', 'orderId', 'withdrawalId', 'sweepId', 'chainRef', 'diffUsdCents', 'firstSeenAt', 'closedAt', 'closeReason'],
  audit: ['action', 'targetType', 'createdAt'],
} as const satisfies Record<string, readonly string[]>;

export type TraceFieldGroup = keyof typeof TRACE_VISIBLE_FIELDS;

function factValue(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'object') return JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x));
  return String(v);
}

/** 按白名单从来源行取明细。**这一层是可见范围的唯一闸**(证伪:放开它,E2E ⑤ 红)。 */
export function pickVisibleFacts(group: TraceFieldGroup, row: Readonly<Record<string, unknown>>): Record<string, string | null> {
  const allowed: readonly string[] = TRACE_VISIBLE_FIELDS[group];
  const out: Record<string, string | null> = {};
  for (const k of Object.keys(row)) {
    if (allowed.includes(k)) out[k] = factValue(row[k]);
  }
  return out;
}

// ── 链接 ──────────────────────────────────────────────────────────────────

/** 节点链接会用到的全部权限键(接口据此算查看者的 `granted`;新增链接目标要同时加在这里,单测钉两边一致)。 */
export const TRACE_LINK_PERMISSIONS = ['deposits.view', 'transactions.view', 'withdrawals.view', 'recon.manage', 'audit.view'] as const;

interface LinkTarget { perm: string; label: string; href: string; note: string | null }

/** 节点 → 它原本所在的页面。能按单号直达的(提现页 `?id=`、差错台维度 / 细类深链)带参数;其余落到列表页并提示按什么搜。 */
function linkTargetOf(node: Pick<TraceNode, 'kind' | 'ref'> & { exception?: { dimension: string; kind: string; windowDay: string | null } }): LinkTarget {
  switch (node.kind) {
    case 'deposit_order':
      return { perm: 'deposits.view', label: '充值订单', href: '/admin/deposits', note: `在充值订单页按单号 ${node.ref} 搜索` };
    case 'journal':
      return { perm: 'transactions.view', label: '交易记录', href: '/admin/transactions', note: '在交易记录页按单号 / 哈希搜索' };
    case 'withdrawal':
    case 'payout':
      // 提现页的 `?id=` 只预填单号,状态筛选仍默认「待审核」(2026-09-29 实机:已完成的单落地后列表是空的)——
      // 这一页不在本卡改动面,先把怎么找写在提示里,改提现页进路线图。
      return {
        perm: 'withdrawals.view', label: '提现审核', href: `/admin/withdrawals?id=${encodeURIComponent(node.ref)}`,
        note: '提现页已按单号筛好;这笔不是「待审核」的话,把状态切到「全部」才看得到',
      };
    case 'exception': {
      const e = node.exception;
      const dim = e ? e.dimension.split(':')[0] : undefined;
      return {
        perm: 'recon.manage', label: '差错台',
        href: exceptionsDeepLinkHref({ dimension: dim, kind: e?.kind, window: e?.windowDay ?? undefined }),
        note: `差错台已按维度 / 细类筛好,单号 ${node.ref}`,
      };
    }
    case 'sweep':
      return { perm: 'recon.manage', label: '资金归集', href: '/admin/sweep', note: '在资金归集页的历次归集里找这笔哈希' };
    case 'chain_observation':
    case 'chain_observation_missing':
      return { perm: 'recon.manage', label: '加密渠道对账', href: '/admin/reconciliation/crypto', note: null };
    case 'audit':
      return { perm: 'audit.view', label: '审计日志', href: '/admin/audit', note: null };
  }
}

/** 按查看者的权限给链接:没有权限 → 不给链接,写明缺哪个权限。 */
export function linkFor(
  node: Pick<TraceNode, 'kind' | 'ref'> & { exception?: { dimension: string; kind: string; windowDay: string | null } },
  granted: ReadonlySet<string>,
): { link: TraceNodeLink | null; linkNote: string | null } {
  const t = linkTargetOf(node);
  if (!granted.has(t.perm)) return { link: null, linkNote: `需要「${permissionLabel(t.perm)}」权限才能打开${t.label}页` };
  return { link: { href: t.href, label: t.label }, linkNote: t.note };
}

// ── 各类节点(来源行 → 节点)────────────────────────────────────────────────

/** 读层喂进来的行只需要这些列;多给的列不会出这一层(明细走白名单)。 */
export interface TraceDepositRow {
  id: string; method: string; channel: string; status: string; reconStatus: string;
  requestedCurrency: string; requestedAmount: string; creditedUsdCents: bigint;
  network: string | null; address: string | null; txHash: string | null; payerRef: string | null;
  createdAt: Date; creditedAt: Date | null;
  [k: string]: unknown;
}

const DEPOSIT_STATUS_TEXT: Readonly<Record<string, string>> = {
  CREATED: '待支付', CONFIRMING: '确认中', CREDITED: '已加值', EXPIRED: '已过期', FAILED: '失败', REVERSED: '已冲正',
};

export function depositOrderNode(row: TraceDepositRow, username: string | null, granted: ReadonlySet<string>): TraceNode {
  const who = username ? `玩家 ${username}` : '玩家';
  const how = row.method === 'CRYPTO'
    ? `${who} 加密充值 ${row.requestedAmount} ${row.requestedCurrency}${row.address ? `,收款地址 ${row.address}` : ''}`
    : `${who} 法币充值 ${row.requestedAmount} ${row.requestedCurrency}(${row.channel}${row.payerRef ? `,通道单号 ${row.payerRef}` : ''})`;
  const base = { kind: 'deposit_order' as const, ref: row.id };
  return {
    key: `deposit_order:${row.id}`, at: row.createdAt.toISOString(), ...base,
    stage: row.method === 'CRYPTO' ? '充值下单(加密)' : '充值下单(法币)',
    status: { domain: 'deposit', value: row.status, text: DEPOSIT_STATUS_TEXT[row.status] ?? row.status },
    usdCents: row.creditedUsdCents > 0n ? row.creditedUsdCents.toString() : null,
    detail: how, inferred: false,
    ...linkFor(base, granted),
    facts: pickVisibleFacts('deposit_order', row),
  };
}

export interface TraceObservationRow {
  id: string; dimension: string; windowDate: string; sourceKind: string; factKey: string; raw: unknown; observedAt: Date;
  [k: string]: unknown;
}

const SOURCE_KIND_TEXT: Readonly<Record<string, string>> = {
  SAME_SOURCE: '同源节点', THIRD_PARTY: '第三方浏览器', CHANNEL_API: '通道接口', FILE: '上传文件',
};

/** 观测原样数据里的转账要素(EVM 与 TRON 两种形状都认;认不出的留空,不猜)。 */
export function observationTransfer(raw: unknown): { from: string | null; to: string | null; value: string | null; token: string | null; decimals: number | null } {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const info = (r.token_info && typeof r.token_info === 'object' ? r.token_info : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' && v ? v : typeof v === 'number' ? String(v) : null);
  return {
    from: str(r.from), to: str(r.to), value: str(r.value),
    token: str(r.token) ?? str(info.symbol),
    decimals: typeof info.decimals === 'number' ? info.decimals : null,
  };
}

/** 最小单位 → 可读小数(去尾 0);小数位不知道就原样给最小单位并注明。 */
export function formatBaseUnits(value: string, decimals: number | null): string {
  if (decimals === null || !/^\d+$/.test(value)) return `${value}(最小单位)`;
  const v = BigInt(value);
  const base = 10n ** BigInt(decimals);
  const frac = (v % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac ? `${v / base}.${frac}` : `${v / base}`;
}

export function observationNode(row: TraceObservationRow, decimals: number | null, granted: ReadonlySet<string>): TraceNode {
  const t = observationTransfer(row.raw);
  const amount = t.value ? `${formatBaseUnits(t.value, t.decimals ?? decimals)}${t.token ? ` ${t.token}` : ''}` : '金额未知';
  const hash = row.factKey.split(':')[0];
  const base = { kind: 'chain_observation' as const, ref: hash };
  return {
    key: `chain_observation:${row.id}`, at: row.observedAt.toISOString(), ...base,
    stage: '链上观测',
    status: { domain: null, value: 'OBSERVED', text: `已取到 · ${SOURCE_KIND_TEXT[row.sourceKind] ?? row.sourceKind}` },
    usdCents: null,
    detail: `链上 ${amount}${t.from ? `,从 ${t.from}` : ''}${t.to ? ` 到 ${t.to}` : ''}(窗口日 ${row.windowDate})`,
    inferred: false,
    ...linkFor(base, granted),
    facts: pickVisibleFacts('chain_observation', row),
  };
}

/** 那一天那条链的取数轮(读层按订单时刻所在的租户窗口日取最新一行);`null` = 当天没有取数记录。 */
export interface TraceChainRunInfo {
  windowDate: string;
  scanPlan: { mode?: unknown; planned?: unknown; fullSet?: unknown; truncated?: unknown } | null;
}

/**
 * 没有链上观测时说什么(卡第 1 节第 4 条:**不留空白**)。三种:
 * 当天还没取数 · 当天取过数(选址 / 全扫,带规模)· 当天取过数但没记范围(老轮次)。
 */
export function missingObservationNote(windowDate: string, run: TraceChainRunInfo | null): string {
  if (!run) return `当天(${windowDate})这条链还没有链上取数记录,暂无链上观测 —— 取数每天跑一轮,跑完后再查`;
  const p = run.scanPlan;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const planned = n(p?.planned), fullSet = n(p?.fullSet), truncated = n(p?.truncated);
  const scope = p && planned !== null && fullSet !== null
    ? `当天取数${p.mode === 'SELECTED' ? '按选址' : '全扫'}:计划 ${planned} 个地址 / 全集 ${fullSet} 个${truncated ? `,截掉 ${truncated} 个` : ''}`
    : '当天取数没有记录取数范围';
  return `这个地址当天(${windowDate})不在取数范围内,没有链上观测(${scope};长期没收过钱的冷地址按轮转隔几天才扫一次,不代表钱没到)`;
}

export function missingObservationNode(
  order: Pick<TraceDepositRow, 'id' | 'txHash' | 'createdAt' | 'creditedAt'>, windowDate: string, run: TraceChainRunInfo | null, granted: ReadonlySet<string>,
): TraceNode {
  const at = (order.creditedAt ?? order.createdAt).toISOString();
  const base = { kind: 'chain_observation_missing' as const, ref: order.txHash ?? order.id };
  return {
    key: `chain_observation_missing:${order.id}`, at, ...base,
    stage: '链上观测',
    status: { domain: null, value: 'MISSING', text: '没有观测' },
    usdCents: null,
    detail: missingObservationNote(windowDate, run),
    inferred: false,
    ...linkFor(base, granted),
    facts: {},
  };
}

export type TraceJournalRole = 'credit' | 'settle' | 'reversal' | 'withdrawal';

const JOURNAL_ROLE_TEXT: Readonly<Record<TraceJournalRole, string>> = {
  credit: '入账凭证', settle: '结算凭证', reversal: '冲正凭证', withdrawal: '提现扣款凭证',
};

export interface TraceJournalRow {
  id: string; type: string; createdAt: Date;
  /** 凭证各分录金额(带符号,最小单位)。 */
  postingAmounts: readonly bigint[];
  [k: string]: unknown;
}

/** 凭证金额 = 借方(正分录)之和 —— 借贷相抵,正负两边等额。 */
export function journalGrossCents(amounts: readonly bigint[]): bigint {
  return amounts.reduce((s, a) => (a > 0n ? s + a : s), 0n);
}

export function journalNode(row: TraceJournalRow, role: TraceJournalRole, ownerRef: string, granted: ReadonlySet<string>): TraceNode {
  const base = { kind: 'journal' as const, ref: ownerRef };
  return {
    key: `journal:${row.id}`, at: row.createdAt.toISOString(), ...base,
    stage: JOURNAL_ROLE_TEXT[role],
    status: { domain: null, value: 'POSTED', text: '已记账' },
    usdCents: journalGrossCents(row.postingAmounts).toString(),
    detail: `${JOURNAL_ROLE_TEXT[role]}(凭证 ${row.id},关联单号 ${ownerRef})`,
    inferred: false,
    ...linkFor(base, granted),
    facts: pickVisibleFacts('journal', row),
  };
}

export interface TraceSweepRow {
  id: string; network: string; fromAddress: string; toAddress: string; txHash: string; usdCents: bigint; status: string; createdAt: Date;
  [k: string]: unknown;
}

const SWEEP_STATUS_TEXT: Readonly<Record<string, string>> = { PENDING: '待验真', VERIFIED: '已验真', MISMATCH: '验真失败' };

/** 两个地址是不是同一个:`0x` 开头不区分大小写(EVM),其余原样比(TRON base58)。 */
export function sameAddress(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return isHexPrefixed(a) || isHexPrefixed(b) ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * **归集推断**(卡第 1 节第 4 条):归集记录没有订单外键,按「同一条链 · 同一充值地址 · 入账之后最近的那次归集」认。
 * 返回 `null` = 还没归集(或归集记录不在取到的范围里)。一次归集可能扫走同一地址上的多笔充值,所以多张订单会推到同一笔归集。
 */
export function inferSweepFor(
  order: { network: string | null; address: string | null; at: Date },
  sweeps: readonly Pick<TraceSweepRow, 'id' | 'network' | 'fromAddress' | 'createdAt'>[],
): string | null {
  if (!order.network || !order.address) return null;
  let best: { id: string; t: number } | null = null;
  for (const s of sweeps) {
    if (s.network !== order.network || !sameAddress(s.fromAddress, order.address)) continue;
    const t = s.createdAt.getTime();
    if (t < order.at.getTime()) continue;
    if (!best || t < best.t) best = { id: s.id, t };
  }
  return best?.id ?? null;
}

export function sweepNode(row: TraceSweepRow, inferred: boolean, granted: ReadonlySet<string>): TraceNode {
  const base = { kind: 'sweep' as const, ref: row.txHash };
  return {
    key: `sweep:${row.id}`, at: row.createdAt.toISOString(), ...base,
    stage: '归集',
    status: { domain: 'sweep', value: row.status, text: SWEEP_STATUS_TEXT[row.status] ?? row.status },
    usdCents: row.usdCents.toString(),
    detail: inferred
      ? `推断:这笔归集从同一充值地址 ${row.fromAddress} 转出,是入账之后最近的一次(归集记录不带订单号,按地址与时间先后推断)`
      : `从 ${row.fromAddress} 归集到 ${row.toAddress}`,
    inferred,
    ...linkFor(base, granted),
    facts: pickVisibleFacts('sweep', row),
  };
}

export interface TraceWithdrawalRow {
  id: string; status: string; payoutStatus: string; amount: bigint; currency: string;
  network: string | null; toAddress: string | null; txHash: string | null; payoutError: string | null;
  createdAt: Date; updatedAt: Date;
  [k: string]: unknown;
}

const WITHDRAWAL_STATUS_TEXT: Readonly<Record<string, string>> = {
  PENDING: '待审核', PROCESSING: '处理中', COMPLETED: '已完成', FAILED: '失败', CANCELLED: '已取消',
};
const PAYOUT_STATUS_TEXT: Readonly<Record<string, string>> = {
  NONE: '尚未出款', QUEUED: '待打款', SENT: '确认中', CONFIRMED: '已到账', FAILED: '已退回', STALLED: '打款失败·待处理', DISPUTED: '打款存疑·待核实',
};

/**
 * 提现 → 一到两个节点:提现申请(建单时刻)· 出款回执(已广播才有;时刻取单据最后更新,单据上没有单独的出款时刻列)。
 */
export function withdrawalNodes(row: TraceWithdrawalRow, username: string | null, granted: ReadonlySet<string>): TraceNode[] {
  const base = { kind: 'withdrawal' as const, ref: row.id };
  const out: TraceNode[] = [{
    key: `withdrawal:${row.id}`, at: row.createdAt.toISOString(), ...base,
    stage: '提现申请',
    status: { domain: 'withdrawal', value: row.status, text: WITHDRAWAL_STATUS_TEXT[row.status] ?? row.status },
    usdCents: row.amount.toString(),
    detail: `${username ? `玩家 ${username} ` : ''}申请提现${row.toAddress ? `到 ${row.toAddress}` : ''}`,
    inferred: false,
    ...linkFor(base, granted),
    facts: pickVisibleFacts('withdrawal', row),
  }];
  if (row.payoutStatus !== 'NONE' && row.payoutStatus !== 'QUEUED') {
    const pbase = { kind: 'payout' as const, ref: row.id };
    out.push({
      key: `payout:${row.id}`, at: row.updatedAt.toISOString(), ...pbase,
      stage: '出款回执',
      status: { domain: 'payout', value: row.payoutStatus, text: PAYOUT_STATUS_TEXT[row.payoutStatus] ?? row.payoutStatus },
      usdCents: null,
      detail: row.txHash
        ? `出款交易 ${row.txHash}${row.payoutStatus === 'FAILED' && row.payoutError ? `(失败原因:${row.payoutError})` : ''}(时刻为单据最后更新时间)`
        : `还没有出款交易哈希${row.payoutError ? `(${row.payoutError})` : ''}`,
      inferred: false,
      ...linkFor(pbase, granted),
      facts: {},
    });
  }
  return out;
}

export interface TraceExceptionRow {
  id: string; dimension: string; kind: string; status: string; severity: string; source: string;
  windowDay: string | null; diffUsdCents: bigint | null; firstSeenAt: Date;
  [k: string]: unknown;
}

const EXCEPTION_STATUS_TEXT: Readonly<Record<string, string>> = {
  OPEN: '待处理', CLAIMED: '处理中', PENDING_REVIEW: '待复核', CLOSED: '已关闭', AUTO_CLEARED: '已自愈',
};

export function exceptionNode(row: TraceExceptionRow, granted: ReadonlySet<string>): TraceNode {
  const label = (KIND_REGISTRY as Record<string, { label: string }>)[row.kind]?.label ?? row.kind;
  const base = { kind: 'exception' as const, ref: row.id, exception: { dimension: row.dimension, kind: row.kind, windowDay: row.windowDay } };
  const { link, linkNote } = linkFor(base, granted);
  return {
    key: `exception:${row.id}`, at: row.firstSeenAt.toISOString(), kind: 'exception', ref: row.id,
    stage: '差错单',
    status: { domain: 'exception', value: row.status, text: EXCEPTION_STATUS_TEXT[row.status] ?? row.status },
    usdCents: row.diffUsdCents !== null ? row.diffUsdCents.toString() : null,
    detail: `${row.dimension} · ${label}(${row.severity === 'CRITICAL' ? '严重' : '一般'})`,
    inferred: false,
    link, linkNote,
    facts: pickVisibleFacts('exception', row),
  };
}

export interface TraceAuditRow {
  id: string; action: string; targetType: string | null; targetId: string | null; createdAt: Date;
  [k: string]: unknown;
}

/** 审计摘要:只列动作与时刻(谁做的、从哪个 IP、附带了什么,一律不出这一层)。 */
export function auditNode(row: TraceAuditRow, granted: ReadonlySet<string>): TraceNode {
  const base = { kind: 'audit' as const, ref: row.targetId ?? row.id };
  return {
    key: `audit:${row.id}`, at: row.createdAt.toISOString(), ...base,
    stage: '审计',
    status: { domain: null, value: 'AUDIT', text: '操作记录' },
    usdCents: null,
    detail: auditActionLabel(row.action),
    inferred: false,
    ...linkFor(base, granted),
    facts: pickVisibleFacts('audit', row),
  };
}

// ── 汇总 ──────────────────────────────────────────────────────────────────

/** 去重(同一行被两条路径找到只留一个)+ 按时刻升序;同一时刻按环节先后。 */
export function sortTraceNodes(nodes: readonly TraceNode[]): TraceNode[] {
  const seen = new Map<string, TraceNode>();
  for (const n of nodes) if (!seen.has(n.key)) seen.set(n.key, n);
  return [...seen.values()].sort((a, b) => {
    const d = Date.parse(a.at) - Date.parse(b.at);
    return d !== 0 ? d : KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
  });
}

/** 每类来源行最多取多少条。按玩家 / 地址查时取最近的这些笔,更早的写明去哪查。 */
export const TRACE_LIMITS = { orders: 20, withdrawals: 20, sweeps: 50, observations: 200, exceptions: 100, audits: 200 } as const;

/**
 * 截断说明:某类来源行取满了上限 = 可能还有更早的没列出来,**必须说出来**(不许让运营以为这就是全部)。
 * 这是一页查询,不存在「下一轮接着取」;没列出的那部分由运营换更窄的查法(按哈希 / 单号)或去列表页翻。
 */
export function truncationNotices(counts: Partial<Record<keyof typeof TRACE_LIMITS, number>>): string[] {
  const words: Record<keyof typeof TRACE_LIMITS, string> = {
    orders: '充值单', withdrawals: '提现单', sweeps: '归集记录', observations: '链上观测', exceptions: '差错单', audits: '审计记录',
  };
  const out: string[] = [];
  for (const k of Object.keys(TRACE_LIMITS) as (keyof typeof TRACE_LIMITS)[]) {
    const n = counts[k];
    if (n !== undefined && n >= TRACE_LIMITS[k]) {
      out.push(`${words[k]}只列了最近 ${TRACE_LIMITS[k]} 条,可能还有更早的没列出来 —— 换按哈希或单号查,或到对应列表页按玩家筛`);
    }
  }
  return out;
}

/** 查不到任何东西时的说明(按查法说清去哪核)。 */
export function emptyTraceText(type: TraceQueryType): string {
  switch (type) {
    case 'hash': return '本租户没有用到这个哈希的充值、提现、归集或链上观测。请核对哈希(是否贴全、是否别的链),或让玩家提供订单号';
    case 'order': return '本租户没有这个单号的充值或提现(需完整单号)。SGPay 单号可直接贴;单号前几位查询请去充值订单页';
    case 'player': return '本租户没有这个玩家(需完整用户名或玩家 id)';
    case 'address': return '本租户没有用到这个地址的充值、提现或归集(需完整地址)';
  }
}
