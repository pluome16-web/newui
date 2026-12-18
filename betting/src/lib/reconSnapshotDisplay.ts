/**
 * 差错单详情抽屉「两边证据」里**单个字段值**的展示形态(纯函数,无 IO)。
 *
 * 快照是各维度自己写的 JSON(`reconExceptions.openOrRecur` 原样落库),值可能是标量、标量数组、
 * 对象数组或嵌套对象。抽屉原来一律 `String(v ?? '—')`,对象 / 对象数组会显示成字面量
 * `[object Object]`(T36 实机发现:D08 `lines`、D05 `sgpayDuplicates`、D08 `_candidates`)。
 *
 * 口径:
 * - **标量逐字不变**:`String(v)`,null / undefined → `—`,与改前完全一致,不加引号、不加括号;
 * - 标量数组 → 一项一行;对象数组 → 小表格(列 = 各行键的并集,按首次出现排序);
 *   普通对象 → 键值对;空数组 / 空对象 → `(空)`(改前空数组显示成空白格);
 * - 表格 / 键值对里再往下嵌套的值不再展开,`JSON.stringify` 成一行(空的同样给 `(空)`);
 *   对象与标量混在一个数组里 → 整体 `JSON.stringify` 多行缩进。
 */
import { tokenAmountText } from './cryptoReconRunsViewSpec';

export type SnapshotValueView =
  | { kind: 'text'; text: string }
  | { kind: 'list'; items: string[] }
  | { kind: 'table'; columns: string[]; rows: string[][] }
  | { kind: 'fields'; entries: Array<[string, string]> }
  | { kind: 'json'; text: string };

export const SNAPSHOT_EMPTY_TEXT = '(空)';

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isScalar(v: unknown): boolean {
  return v === null || v === undefined || (typeof v !== 'object' && typeof v !== 'function');
}

/**
 * 人话选项(T41,走查前修复第 7 条):给运营看的那一层才传;不传 = 原样(技术详情、既有调用逐字不变)。
 *  · `labelOf`:表格列名 / 键值对的键 → 中文标签(认不出的键由调用方决定,通常原样);
 *  · `humanBool`:`true` / `false` → 「是」/「否」。
 */
export interface SnapshotViewOpts {
  labelOf?: (key: string) => string;
  humanBool?: boolean;
}

function scalarText(v: unknown, o?: SnapshotViewOpts): string {
  if (o?.humanBool && typeof v === 'boolean') return v ? '是' : '否';
  return String(v ?? '—');
}

function safeJson(v: unknown, indent?: number): string {
  try {
    return JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x), indent) ?? scalarText(v);
  } catch {
    return scalarText(v);
  }
}

/** 表格格子 / 键值对的值:标量同 `scalarText`,空数组 / 空对象同顶层给 `(空)`,再往下的嵌套压成一行 JSON。 */
function cellText(v: unknown, o?: SnapshotViewOpts): string {
  if (isScalar(v)) return scalarText(v, o);
  if (Array.isArray(v) ? v.length === 0 : isPlainObject(v) && Object.keys(v).length === 0) return SNAPSHOT_EMPTY_TEXT;
  if (o && Array.isArray(v) && v.every(isScalar)) return v.map((x) => scalarText(x, o)).join('、');
  return safeJson(v);
}

export function snapshotValueView(v: unknown, o?: SnapshotViewOpts): SnapshotValueView {
  const label = o?.labelOf ?? ((k: string) => k);
  if (isScalar(v)) return { kind: 'text', text: scalarText(v, o) };

  if (Array.isArray(v)) {
    if (v.length === 0) return { kind: 'text', text: SNAPSHOT_EMPTY_TEXT };
    if (v.every(isScalar)) return { kind: 'list', items: v.map((x) => scalarText(x, o)) };
    if (v.every(isPlainObject)) {
      const columns: string[] = [];
      for (const row of v) for (const k of Object.keys(row)) if (!columns.includes(k)) columns.push(k);
      return { kind: 'table', columns: columns.map(label), rows: v.map((row) => columns.map((c) => (c in row ? cellText(row[c], o) : '—'))) };
    }
    return { kind: 'json', text: safeJson(v, 2) };
  }

  if (isPlainObject(v)) {
    const entries = Object.entries(v);
    if (entries.length === 0) return { kind: 'text', text: SNAPSHOT_EMPTY_TEXT };
    return { kind: 'fields', entries: entries.map(([k, x]) => [label(k), cellText(x, o)]) };
  }

  return { kind: 'json', text: safeJson(v, 2) };
}

// ── 快照字段的中文标签(T41,走查前修复第 7 条)────────────────────────────────────────
//
// 实机走查时差错详情把 `oursSnapshot` / `lineId` / `_candidates` / `status CREDITED` 原样给运营看。快照是各维度自己写的 JSON,
// 键名是写入点的内部字段名 —— 这张表把**运营看得懂、用得上**的键翻成中文;**表里没有的键不在正文里显示**,
// 只在抽屉底部折叠的「技术详情(给技术排查用)」里原样列出(那里保留原始快照,排查时要看原文)。
// 加新维度 / 新快照字段时:运营需要看的,在这里补一行中文名;不补,它就只在技术详情里。
export const SNAPSHOT_FIELD_LABELS: Readonly<Record<string, string>> = {
  // 订单 / 我方记录
  orderId: '订单号', status: '状态', orderStatus: '订单状态', requestedAmount: '下单金额', requestedCurrency: '下单币种',
  creditedUsdCents: '已入账金额(美元)', paidMinor: '实付(最小单位)', feeMinor: '手续费(最小单位)', currency: '币种',
  providerNo: '通道单号', receivedAmount: '通道实付金额', lockedRate: '下单时锁定牌价', subChannel: '子通道',
  chargedFeeMinor: '实扣手续费(最小单位)', contractFeeMinor: '合同价手续费(最小单位)', rateBps: '合同费率(万分之)',
  fixedMinor: '每笔固定费(最小单位)', feeSource: '手续费来源', field: '不一致的字段',
  // 流水文件核对(D08)
  batchId: '流水批次', channel: '通道', source: '流水来源', lines: '流水行', reference: '流水单号', lineId: '流水行编号',
  _candidates: '候选订单', orderIds: '候选订单号', unique: '是否唯一候选', reason: '原因', _note: '说明',
  // 链上事实(D01 / D02 / D03 / D04)
  txHash: '交易哈希', logIndex: '日志序号', from: '付款地址', to: '收款地址', valueBaseUnits: '链上金额',
  tokenSymbol: '代币', tokenContract: '代币合约', decimals: '代币小数位', network: '链', symbol: '代币',
  toAddress: '收款地址', fromAddress: '付款地址', address: '地址', role: '地址用途', receivedBaseUnits: '我方记录到账',
  netBaseUnits: '应付净额', baseUnits: '金额', onChainBaseUnits: '链上金额',
  frozenBalanceBaseUnits: '被冻结余额', frozenBalanceUsdCents: '被冻结余额(美元)', freezeFn: '冻结检查方式',
  blockNumber: '区块高度', readAt: '读取时刻', pointQuery: '点查结论', amount: '金额(最小单位)',
  // 账本闭合(D20)/ 账本自洽(D15)
  matchedEntryCount: '查到的入账凭证数', journalAmountUsdCents: '凭证金额(美元)', idempotencyKeysTried: '按哪些入账键查过',
  entryId: '记账凭证', sumMinor: '借贷合计(最小单位)', accountId: '账户', accountIds: '账户', type: '账户类型',
  balanceMinor: '账户余额(最小单位)', postingsSumMinor: '分录合计(最小单位)', foreignTenantCount: '涉及的其他租户数',
  accountType: '账户类型', accountCurrency: '账户币种', amountMinor: '金额(最小单位)',
  // 余额粗核(D06)/ 调节表(D22 / D23)
  window: '窗口', creditedFrom: '起点快照时刻', creditedTo: '终点快照时刻', orderCount: '入账笔数', netCreditedMinor: '应得净额(最小单位)',
  prevSnapshot: '起点快照', nextSnapshot: '终点快照', balanceDeltaMinor: '对方余额变化(最小单位)', toleranceMinor: '容差(最小单位)',
  snapshotDate: '快照日', takenAt: '拍摄时刻', sheetId: '调节表', channelKey: '通道', oursMinor: '我方(最小单位)',
  adjustedOursMinor: '调节后我方(最小单位)', unit: '单位', theirsMinor: '对方(最小单位)', cutoffAt: '截止时刻',
  // 通用说明
  detail: '说明', detectedBy: '发现途径', detectedByLabel: '发现途径', _verifyNote: '验真说明', usdUnavailable: '美元换算不了的原因',
  supportClaim: '客服代建记录', sgpayDuplicates: '通道重复回调',
};

export function snapshotFieldLabel(key: string): string | null {
  return Object.prototype.hasOwnProperty.call(SNAPSHOT_FIELD_LABELS, key) ? SNAPSHOT_FIELD_LABELS[key] : null;
}

/** 内部保留键:任何地方都不显示(`reconExceptions.withEvidenceKey` 写的去重证据键)。 */
const INTERNAL_KEYS = new Set(['_evidenceKey']);

/** 链上「最小单位」金额的键(`valueBaseUnits` / `receivedBaseUnits` / `baseUnits` …)。 */
export function isBaseUnitsKey(key: string): boolean {
  return /(^b|B)aseUnits$/.test(key);
}

/**
 * 快照里最小单位金额的人看写法(T41 第 2 / 7 条):小数位与代币取单上**链上事实**(`theirsSnapshot.decimals` /
 * `tokenSymbol`,与差额同一来源 `reconDiffDecimalsOf`),换算复用 `tokenAmountText`;小数位取不到 → 原样 + 「(最小单位)」,
 * 不猜(money.ts 里代币登记的是记账刻度,不是链上小数位)。不是整数 → `null`(调用方按普通值显示)。
 */
export function snapshotBaseUnitsText(v: unknown, decimals: number | null, symbol: string | null): string | null {
  const ok = (typeof v === 'string' && /^-?\d+$/.test(v)) || (typeof v === 'number' && Number.isSafeInteger(v));
  if (!ok) return null;
  const text = tokenAmountText(BigInt(v as string | number), decimals);
  return decimals !== null && symbol ? `${text} ${symbol}` : text;
}

/**
 * 给运营看的那一层:只留有中文标签的键(`label` 已翻好),其余键名列进 `unlabeled`(页面据此提示「另有 N 项见技术详情」)。
 * 顺序按快照原样。
 */
export function humanSnapshotEntries(snapshot: unknown): { entries: Array<{ key: string; label: string; value: unknown }>; unlabeled: string[] } {
  const raw = isPlainObject(snapshot) ? snapshot : {};
  const entries: Array<{ key: string; label: string; value: unknown }> = [];
  const unlabeled: string[] = [];
  for (const [k, v] of Object.entries(raw)) {
    if (INTERNAL_KEYS.has(k)) continue;
    const label = snapshotFieldLabel(k);
    if (label === null) unlabeled.push(k); else entries.push({ key: k, label, value: v });
  }
  return { entries, unlabeled };
}
