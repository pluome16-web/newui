/**
 * **余额调节页 · 展示纯层**(T15 第③段,战役「对账优化」,PRD `docs/prd/2026-09-22-reconciliation-system.md` T10 页)。
 * 无 IO、不带 `server-only`:页面、接口、单测、E2E 都直接 import。
 *
 * 口径(任务卡 `task-15-准调节表.md` §1 第 10 条):
 * · **只读第②段落好的表,不现算** —— 结论(平 / 不平 / 核不了)一律取落库的 `outcome`,这里不重判;
 *   「调节后我方 / 差额」只是把落库的调节项按落库的方向加总给人看(方向正负号走纯层 `directionSign`,不在这里另写)。
 * · **核不了不许显示成 0 或空白**:我方 / 对方取不到写「取不到」,原因取 `unresolvedReason`,落库时没写原因也要说出来。
 * · 期初未解释差额(口径 C,D-600)要看得出是**起算日锚定的常驻项**:标签带起算日,说明写「之后每天读回同一个值」。
 * · 调节项逐张链接:差错单 → 差错台 `?id=`;提现 → 提现页 `?id=`;充值单 / 归集 → 资金追踪 `?type=&q=`;
 *   法币出金登记 → 法币渠道对账「余额粗核」页签。没有对应页面权限的不给链接、写明缺哪个权限(同资金追踪 T19a)。
 */
import {
  DIRECTION_TABLE, directionSign, parseChannelKey, sheetDimensionOf,
  type SheetDirection, type SheetRefType,
} from './reconBalanceSheetSpec';
import { exceptionsDeepLinkHref } from './reconExceptionDeepLinkSpec';
import { traceHref } from './fundsTraceSpec';
import { formatBaseUnits } from './fundsMath';
import { fromMinorUnits, isSupportedCurrency } from './money';
import { ALL_NETWORK_SPECS } from './networkSpec';
import { permissionLabel } from './permissions';

export const CLOSE_PAGE_PATH = '/admin/reconciliation/close';
export const CLOSE_API_PATH = '/api/admin/reconciliation/close';

/** 一次最多看多少天(按日期 × 通道列表,通道数个位数)。 */
export const CLOSE_MAX_SPAN_DAYS = 31;
/** 不带日期时默认看多少天(以本租户最新一张表的日期为止)。 */
export const CLOSE_DEFAULT_SPAN_DAYS = 7;

export const SHEET_OUTCOMES = ['BALANCED', 'UNBALANCED', 'UNRESOLVABLE'] as const;
export type SheetOutcomeCode = (typeof SHEET_OUTCOMES)[number];

export const OUTCOME_TEXT: Readonly<Record<SheetOutcomeCode, string>> = {
  BALANCED: '平', UNBALANCED: '不平', UNRESOLVABLE: '核不了',
};

export const DIRECTION_TEXT: Readonly<Record<SheetDirection, string>> = {
  '+': '加到我方', '-': '从我方扣', note: '附注(不入式)',
};

// ── 查询参数 ─────────────────────────────────────────────────────────────────────

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function first(v: string | string[] | undefined | null): string | undefined {
  if (v === null) return undefined;
  return Array.isArray(v) ? v[0] : v;
}

/** `YYYY-MM-DD` 加减天数(按 UTC 日历,窗口日只是标签,不涉及时区换算)。 */
export function shiftDay(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function isRealDay(s: string): boolean {
  return DAY_RE.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
}

export interface CloseQuery {
  /** 缺省 = 由读层按「本租户最新一张表的日期」补。 */
  from: string | null;
  to: string | null;
  channelKey: string | null;
  outcome: SheetOutcomeCode | null;
}

export type ParsedCloseQuery = { ok: true; query: CloseQuery } | { ok: false; reason: string };

/**
 * 地址栏 / 接口参数 `?from=&to=&channel=&outcome=` → 查询。**接口**对不合法的参数返回原因(400);
 * **页面**拿到不合法的参数照常按默认范围打开(见 {@link closeDeepLinkQuery})。
 */
export function parseCloseQuery(sp: Record<string, string | string[] | undefined | null>): ParsedCloseQuery {
  const from = first(sp.from) || null;
  const to = first(sp.to) || null;
  const channel = first(sp.channel) || null;
  const outcome = first(sp.outcome) || null;
  if (from !== null && !isRealDay(from)) return { ok: false, reason: '开始日期格式应为 YYYY-MM-DD' };
  if (to !== null && !isRealDay(to)) return { ok: false, reason: '结束日期格式应为 YYYY-MM-DD' };
  if ((from === null) !== (to === null)) return { ok: false, reason: '开始日期与结束日期要一起给' };
  if (from !== null && to !== null) {
    if (from > to) return { ok: false, reason: '开始日期不能晚于结束日期' };
    if (shiftDay(from, CLOSE_MAX_SPAN_DAYS - 1) < to) return { ok: false, reason: `一次最多看 ${CLOSE_MAX_SPAN_DAYS} 天` };
  }
  if (channel !== null && !parseChannelKey(channel)) return { ok: false, reason: '认不出的通道' };
  if (outcome !== null && !(SHEET_OUTCOMES as readonly string[]).includes(outcome)) return { ok: false, reason: '结论只能是:平 / 不平 / 核不了' };
  return { ok: true, query: { from, to, channelKey: channel, outcome: outcome as SheetOutcomeCode | null } };
}

/** 页面打开时的查询:参数不合法 → 按默认范围打开(不报错)。 */
export function closeDeepLinkQuery(sp: Record<string, string | string[] | undefined>): CloseQuery {
  const p = parseCloseQuery(sp);
  return p.ok ? p.query : { from: null, to: null, channelKey: null, outcome: null };
}

export function closeHref(q: Partial<CloseQuery>): string {
  const s = new URLSearchParams();
  if (q.from) s.set('from', q.from);
  if (q.to) s.set('to', q.to);
  if (q.channelKey) s.set('channel', q.channelKey);
  if (q.outcome) s.set('outcome', q.outcome);
  const t = s.toString();
  return t ? `${CLOSE_PAGE_PATH}?${t}` : CLOSE_PAGE_PATH;
}

/** 查询范围补齐:没给日期 → 以 `latestDay`(本租户最新一张表的日期,一张都没有就用 `today`)往前 7 天。 */
export function resolveRange(q: CloseQuery, latestDay: string | null, today: string): { from: string; to: string } {
  if (q.from && q.to) return { from: q.from, to: q.to };
  const to = latestDay ?? today;
  return { from: shiftDay(to, -(CLOSE_DEFAULT_SPAN_DAYS - 1)), to };
}

// ── 通道与金额 ─────────────────────────────────────────────────────────────────

function networkLabel(network: string): string {
  return ALL_NETWORK_SPECS.find((s) => s.network === network)?.label ?? network;
}

/** 通道的人话名:加密 = 「链 · 代币」,法币 = 「法币 · 通道」。认不出的键原样。 */
export function channelLabel(channelKey: string, unit: string): string {
  const ref = parseChannelKey(channelKey);
  if (!ref) return channelKey;
  return ref.family === 'crypto' ? `${networkLabel(ref.network)} · ${unit}` : `法币 · ${ref.channel}`;
}

/**
 * 最小单位 → 页面写法(带单位)。加密按落表时的 `decimals`;法币按币种登记表(认不出的币种写「最小单位」,不猜小数位)。
 * `null` → `null`(调用方写「取不到」,不写 0)。
 */
export function sheetAmountText(minor: bigint | string | null, unit: string, decimals: number | null): string | null {
  if (minor === null) return null;
  const v = typeof minor === 'bigint' ? minor : BigInt(minor);
  const neg = v < 0n;
  const abs = neg ? -v : v;
  let body: string;
  if (decimals !== null) body = formatBaseUnits(abs, decimals);
  else if (isSupportedCurrency(unit)) body = fromMinorUnits(abs, unit);
  else return `${neg ? '-' : ''}${abs.toString()} ${unit}(最小单位)`;
  const [int, frac] = body.split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${grouped}${frac ? `.${frac}` : ''} ${unit}`;
}

// ── 调节项 JSON(第②段 `itemsToJson` 的落库形状)──────────────────────────────────

export interface StoredSheetRef { type: SheetRefType; id: string }
export interface StoredSheetItem {
  kind: string; label: string; direction: SheetDirection; amountMinor: string;
  count: number; unknownAmountCount: number; refs: StoredSheetRef[];
}

const REF_TYPES: readonly SheetRefType[] = ['exception', 'withdrawal', 'order', 'sweep', 'merchant_withdrawal', 'sheet'];

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** 解析 `itemsJson`;形状认不出 → `null`(页面写「调节项读不出」,不当成没有调节项)。 */
export function parseStoredItems(json: unknown): StoredSheetItem[] | null {
  if (!Array.isArray(json)) return null;
  const out: StoredSheetItem[] = [];
  for (const it of json) {
    if (!isObj(it)) return null;
    const { kind, label, direction, amountMinor, count, unknownAmountCount, refs } = it;
    if (typeof kind !== 'string' || typeof label !== 'string') return null;
    if (direction !== '+' && direction !== '-' && direction !== 'note') return null;
    if (typeof amountMinor !== 'string' || !/^-?\d+$/.test(amountMinor)) return null;
    if (!Number.isInteger(count) || !Number.isInteger(unknownAmountCount) || !Array.isArray(refs)) return null;
    const rs: StoredSheetRef[] = [];
    for (const r of refs) {
      if (!isObj(r) || typeof r.id !== 'string' || !REF_TYPES.includes(r.type as SheetRefType)) return null;
      rs.push({ type: r.type as SheetRefType, id: r.id });
    }
    out.push({ kind, label, direction, amountMinor, count: count as number, unknownAmountCount: unknownAmountCount as number, refs: rs });
  }
  return out;
}

// ── 链接 ─────────────────────────────────────────────────────────────────────

/** 调节项链接要用到的权限(页面本身要 `recon.manage`;提现页与资金追踪另有自己的键)。 */
export const CLOSE_LINK_PERMISSIONS = ['recon.manage', 'withdrawals.view', 'deposits.view'] as const;

export const WITHDRAWAL_LINK_NOTE = '提现页已按单号筛好;这笔不是「待审核」的话,把状态切到「全部」才看得到';
export const FIAT_WITHDRAWAL_LINK_NOTE = '在「余额粗核」页签下方的商户出金登记里找这一笔(按下面的单号)';

export interface RefLink {
  type: SheetRefType;
  id: string;
  /** 页面上显示的短号(id 末 8 位)。 */
  short: string;
  href: string | null;
  label: string;
  note: string | null;
}

export interface RefLinkContext {
  granted: ReadonlySet<string>;
  /** 归集 id → 链上哈希(读层按本租户查好);没有 = 链到资金归集页。 */
  sweepHashes: ReadonlyMap<string, string>;
}

function needPerm(perm: string, what: string): string {
  return `需要「${permissionLabel(perm)}」权限才能打开${what}`;
}

/** 一条引用 → 链接。**拼地址只走各页自己的那份函数**(差错台深链 / 资金追踪深链),不在这里手拼参数名。 */
export function sheetRefLink(ref: StoredSheetRef, ctx: RefLinkContext): RefLink {
  const base = { type: ref.type, id: ref.id, short: ref.id.slice(-8) };
  switch (ref.type) {
    case 'exception':
      return { ...base, label: '差错单', href: exceptionsDeepLinkHref({ id: ref.id }), note: null };
    case 'withdrawal':
      if (!ctx.granted.has('withdrawals.view')) return { ...base, label: '提现', href: null, note: needPerm('withdrawals.view', '提现页') };
      return { ...base, label: '提现', href: `/admin/withdrawals?id=${encodeURIComponent(ref.id)}`, note: WITHDRAWAL_LINK_NOTE };
    case 'order':
      if (!ctx.granted.has('deposits.view')) return { ...base, label: '充值单', href: null, note: needPerm('deposits.view', '资金追踪') };
      return { ...base, label: '充值单', href: traceHref({ type: 'order', q: ref.id }), note: '在资金追踪里看这笔充值走到了哪一步' };
    case 'sweep': {
      if (!ctx.granted.has('deposits.view')) return { ...base, label: '归集', href: null, note: needPerm('deposits.view', '资金追踪') };
      const hash = ctx.sweepHashes.get(ref.id);
      return hash
        ? { ...base, label: '归集', href: traceHref({ type: 'hash', q: hash }), note: '在资金追踪里按这笔归集的链上哈希看' }
        : { ...base, label: '归集', href: '/admin/sweep', note: `这笔归集查不到链上哈希,到资金归集页的历次归集里按单号 ${ref.id} 找` };
    }
    case 'merchant_withdrawal':
      return { ...base, label: '出金登记', href: '/admin/reconciliation/fiat?tab=balance', note: FIAT_WITHDRAWAL_LINK_NOTE };
    default:
      return { ...base, label: '调节表', href: null, note: '调节表之间的引用,没有单独的页面' };
  }
}

// ── 一张表的展示形状 ───────────────────────────────────────────────────────────

export interface SheetRowInput {
  id: string;
  channelKey: string;
  windowDate: string;
  cutoffAt: Date | string | null;
  blockNumber: bigint | string | null;
  unit: string;
  decimals: number | null;
  oursMinor: bigint | string | null;
  theirsMinor: bigint | string | null;
  openingMinor: bigint | string | null;
  itemsJson: unknown;
  outcome: string;
  unresolvedReason: string | null;
  coverageJson: unknown;
  createdAt: Date | string;
}

export interface SheetViewContext extends RefLinkContext {
  /** 本通道的起算日那一行(口径 C);法币 / 还没有起算日 = `null`。 */
  anchor: { sheetId: string; windowDate: string } | null;
  /** 这一天这个通道的 `recon_unbalanced` 差错单 id(按去重键查);没有 = `null`。 */
  unbalancedExceptionId: string | null;
  /** 同一天同一通道一共落了几行(定时一行 + 处置后重算)。 */
  versions: number;
}

export interface SheetItemView {
  kind: string;
  label: string;
  direction: SheetDirection;
  directionText: string;
  /** 金额(带单位);全部金额取不到 = 「取不到」字样,不写 0。 */
  amountText: string;
  count: number;
  unknownAmountCount: number;
  /** 为什么是这个方向(方向表原文)。 */
  why: string;
  /** 期初项:起算日锚定的常驻项。 */
  standing: boolean;
  links: RefLink[];
  /** 落库时每项最多带 200 条引用,超出的张数(只计数、不丢金额)。 */
  moreRefs: number;
}

export interface CoverageView {
  treasuryText: string;
  depositSegmentText: string;
  d04Text: string;
  coverageText: string;
  doubtText: string;
}

export interface SheetView {
  id: string;
  channelKey: string;
  channelLabel: string;
  family: 'crypto' | 'fiat';
  dimension: 'D22' | 'D23';
  windowDate: string;
  cutoffAt: string | null;
  cutoffNote: string | null;
  blockNumber: string | null;
  unit: string;
  oursText: string;
  theirsText: string;
  outcome: SheetOutcomeCode;
  outcomeText: string;
  /** 结论格第二行:平 = 「调节后相符」;不平 = 「差 X」;核不了 = 原因。恒非空。 */
  outcomeDetail: string;
  unresolvedReason: string | null;
  adjustedText: string | null;
  diffText: string | null;
  items: SheetItemView[];
  itemsError: string | null;
  coverage: CoverageView | null;
  unbalancedExceptionLink: RefLink | null;
  versions: number;
  computedAt: string;
}

const NOT_RECORDED = '未记录';

function big(v: bigint | string | null): bigint | null {
  if (v === null) return null;
  return typeof v === 'bigint' ? v : BigInt(v);
}

function coverageView(json: unknown, unit: string, decimals: number | null): CoverageView {
  const c = isObj(json) ? json : {};
  const str = (k: string) => (typeof c[k] === 'string' && /^-?\d+$/.test(c[k] as string) ? c[k] as string : null);
  const num = (k: string) => (typeof c[k] === 'number' && Number.isFinite(c[k]) ? c[k] as number : null);
  const treasury = str('treasuryMinor');
  const seg = str('depositSegmentMinor');
  const scanned = num('scannedCount');
  const expected = num('expectedCount');
  const doubt = num('coverageDoubtCount');
  const d04Day = typeof c.d04WindowDate === 'string' ? c.d04WindowDate : null;
  return {
    treasuryText: treasury === null ? `${NOT_RECORDED}(国库没读到)` : sheetAmountText(treasury, unit, decimals)!,
    depositSegmentText: seg === null ? NOT_RECORDED : sheetAmountText(seg, unit, decimals)!,
    d04Text: d04Day ? `取自 ${d04Day} 那一轮地址余额核对(D04)` : `${NOT_RECORDED}(当期没有地址余额核对结论)`,
    coverageText: scanned === null || expected === null ? NOT_RECORDED : `${scanned} / ${expected} 个地址`,
    doubtText: doubt === null ? NOT_RECORDED : `${doubt} 个`,
  };
}

function itemAmountText(it: StoredSheetItem, unit: string, decimals: number | null): string {
  const known = sheetAmountText(it.amountMinor, unit, decimals)!;
  if (it.unknownAmountCount === 0) return known;
  if (it.unknownAmountCount >= it.count) return `取不到(${it.unknownAmountCount} 张金额未知)`;
  return `${known} + ${it.unknownAmountCount} 张金额取不到`;
}

function toIso(v: Date | string): string {
  return typeof v === 'string' ? v : v.toISOString();
}

/** 一行 `ReconBalanceSheet` → 页面形状。结论只取落库的 `outcome`,不重判。 */
export function buildSheetView(row: SheetRowInput, ctx: SheetViewContext): SheetView {
  const ref = parseChannelKey(row.channelKey);
  const family = ref?.family ?? 'crypto';
  const dimension = sheetDimensionOf(row.channelKey);
  const outcome = ((SHEET_OUTCOMES as readonly string[]).includes(row.outcome) ? row.outcome : 'UNRESOLVABLE') as SheetOutcomeCode;
  const ours = big(row.oursMinor);
  const theirs = big(row.theirsMinor);
  const stored = parseStoredItems(row.itemsJson);
  const itemsError = stored === null ? '调节项读不出(落库形状认不出),这张表的明细无法展示' : null;

  const items: SheetItemView[] = (stored ?? []).map((it) => {
    const standing = it.kind === 'opening';
    let label = it.label || DIRECTION_TABLE[it.kind]?.label || it.kind;
    let why = DIRECTION_TABLE[it.kind]?.why ?? '方向表里没有这一类(按落库时的方向展示)';
    if (standing) {
      const anchorDay = ctx.anchor?.windowDate ?? null;
      label = anchorDay ? `期初未解释差额(起算日 ${anchorDay})` : '期初未解释差额(起算日那一行查不到)';
      why = anchorDay === row.windowDate
        ? '起算日锚定(PO 定口径 C):本日就是起算日 —— 这个通道第一次算得出的那天,「对方 − 调节后我方」记成常驻项;之后每天读回同一个值进式,不再报警'
        : `起算日锚定(PO 定口径 C):${anchorDay ?? '起算日'}那天记下的常驻项,之后每天读回同一个值进式,不再报警;起算日之后新出现的差额照常判不平`;
    }
    return {
      kind: it.kind, label, direction: it.direction, directionText: DIRECTION_TEXT[it.direction],
      amountText: itemAmountText(it, row.unit, row.decimals), count: it.count, unknownAmountCount: it.unknownAmountCount,
      why, standing, links: it.refs.map((r) => sheetRefLink(r, ctx)), moreRefs: standing ? 0 : Math.max(0, it.count - it.refs.length),
    };
  });
  // 期初常驻项排最前,其余入式项在前、附注在后(同类内保持落库顺序)。
  const rank = (i: SheetItemView) => (i.standing ? 0 : i.direction === 'note' ? 2 : 1);
  items.sort((a, b) => rank(a) - rank(b));

  let adjustedText: string | null = null;
  let diffText: string | null = null;
  let diffMinor: bigint | null = null;
  if (outcome !== 'UNRESOLVABLE' && stored !== null && ours !== null && theirs !== null) {
    let adjusted = ours;
    for (const it of stored) adjusted += directionSign(it.direction) * BigInt(it.amountMinor);
    diffMinor = theirs - adjusted;
    adjustedText = sheetAmountText(adjusted, row.unit, row.decimals);
    diffText = sheetAmountText(diffMinor, row.unit, row.decimals);
  }

  const unresolvedReason = outcome === 'UNRESOLVABLE'
    ? (row.unresolvedReason && row.unresolvedReason.trim() ? row.unresolvedReason : '落表时没有写原因(按核不了处理,不当 0)')
    : null;
  const outcomeDetail = outcome === 'BALANCED'
    ? '调节后与对方相符'
    : outcome === 'UNBALANCED'
      ? (diffText ? `对方 − 调节后我方 = ${diffText}` : '差额见差错单')
      : unresolvedReason!;

  return {
    id: row.id, channelKey: row.channelKey, channelLabel: channelLabel(row.channelKey, row.unit), family, dimension,
    windowDate: row.windowDate,
    cutoffAt: row.cutoffAt === null ? null : toIso(row.cutoffAt),
    cutoffNote: row.cutoffAt === null ? '没有截止时刻(对方余额没取到)' : null,
    blockNumber: row.blockNumber === null ? null : String(row.blockNumber),
    unit: row.unit,
    oursText: sheetAmountText(ours, row.unit, row.decimals) ?? '取不到',
    theirsText: sheetAmountText(theirs, row.unit, row.decimals) ?? '取不到',
    outcome, outcomeText: OUTCOME_TEXT[outcome], outcomeDetail, unresolvedReason,
    adjustedText, diffText, items, itemsError,
    coverage: family === 'crypto' ? coverageView(row.coverageJson, row.unit, row.decimals) : null,
    unbalancedExceptionLink: ctx.unbalancedExceptionId ? sheetRefLink({ type: 'exception', id: ctx.unbalancedExceptionId }, ctx) : null,
    versions: ctx.versions,
    computedAt: toIso(row.createdAt),
  };
}

/** 页脚那句「共 N 张:平 a · 不平 b · 核不了 c」。 */
export function outcomeCounts(views: readonly Pick<SheetView, 'outcome'>[]): Record<SheetOutcomeCode, number> {
  const out: Record<SheetOutcomeCode, number> = { BALANCED: 0, UNBALANCED: 0, UNRESOLVABLE: 0 };
  for (const v of views) out[v.outcome] += 1;
  return out;
}

