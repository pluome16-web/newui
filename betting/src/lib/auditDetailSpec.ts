// 审计详情(`AuditLog.metadata`)的**渲染口径**,只有这一份。
//
// 纯层:无 IO、无 `server-only`。审计页(两侧共用同一个客户端组件)直接引它 —— 页面不另算。
//
// ── 为什么有这个文件(2026-09-21,战役「风控与审计整改」T31 · 盘点 #20)─────────────
// 审计页详情格原来是 `JSON.stringify(metadata)`:`user.adjust` 显示 `{"amount":"5000"}`,
// 而 5000 是**分**,运营读成 5000 元(实际 $50.00)。这里按动作把它渲染成人话。
//
// ── 两档 ─────────────────────────────────────────────────────────────────────────
// ① **专用渲染器**(`DEDICATED`):只做金额与风控最常被问的那十来类 —— 调整余额 · 人工入账 · 提现审核 / 打款 ·
//    审批 · 放松管控保存(改前改后) · 冲正 · 封号 / 解封 · 操作员重置两步验证 · 收款地址黑名单 ·
//    操作员登录被锁定 · 导出审计日志(后两类要显示时刻,所以渲染入口收租户时区偏移,见 `renderAuditDetail`)。
//    **只认它认识的字段,不认识的字段忽略**(原文仍可展开看),缺字段不崩、不显示空行。
// ② **回落**:没有专用渲染器的动作,渲染成「键: 值」的紧凑列表 —— 嵌套对象压成一行 `a.b: x`,
//    不再是 JSON 花括号原文。**原文永远保留**(`raw`),页面上可以展开看。
//
// ── 两个后缀不单独写渲染器 ──────────────────────────────────────────────────────
// `<动作>.rejected` / `<动作>.pending_approval` 的 metadata 是「基础动作的字段 + `rejectReason`」/
// 「基础动作的字段 + `approvalId` / `requiredCount`」,所以先摘出这三个字段变成开头一行,
// 剩下的按基础动作渲染 —— 「被拒的调整」与「成功的调整」用同一个渲染器,字段口径不会分家。
//
// ── 金额只走 `money.ts` ─────────────────────────────────────────────────────────
// 分 → 美元一律 `formatUsdCents`(BigInt,字符串上插千分位),小数串一律 `formatUsd`;
// **不 `Number()`、不自己拼 `$`**。库里的金额字段有三种单位,渲染器逐字段标明:
//   · 「最小单位整数串」(`user.adjust` 的 `amount`、`withdrawal.*` 的 `amount`、`usdCents`)→ 分;
//   · 「订单币种的小数串」(`deposit.*` 的 `amount` / `receivedAmount`,币种在 `currency`)→ 原样 + 币种;
//   · 「用户输入原文」(`user.adjust.rejected` 的 `amountInput`)→ 小数串。

import { ACCOUNT_CURRENCY, formatUsd, formatUsdCents, fromMinorUnits, isSupportedCurrency } from './money';
import { AUDIT_PENDING_SUFFIX, AUDIT_REJECTED_SUFFIX, auditActionLabel } from './auditActionLabels';
import { approvalActionLabel } from './approvalLabels';
import { siteDateTime, siteTzLabel } from './siteTime';
import { DEFAULT_TZ_OFFSET_MIN } from './reportWindow';
import { LOCK_VIA, lockViaText, type LockVia } from './operatorSecuritySpec';

/** 一行「名称:值」。 */
export type DetailLine = readonly [label: string, value: string];

export interface AuditDetail {
  /** 详情格里显示的**一行**(超出截断、悬停看全):专用渲染器 = 各行接起来;回落 = `summary` 字段,没有就是各行接起来。 */
  summary: string;
  /** 逐行「名称:值」,悬停时看全。 */
  lines: DetailLine[];
  /** 原文(缩进 JSON),「展开原文」用;`metadata` 为空时是空串。 */
  raw: string;
  /** 走了专用渲染器吗(测试与页面都能问一句)。 */
  dedicated: boolean;
}

type Rec = Record<string, unknown>;
/** 第二个参数是**租户时区偏移(分钟)**:只有要显示时刻的渲染器才读它(`audit.export` 的时间范围 · `admin.login_locked` 的锁定截止)。 */
type Renderer = (m: Rec, tzOffsetMin: number) => DetailLine[];

/**
 * 渲染入口不传时区偏移时的默认口径:**平台固定 UTC+8**(`DEFAULT_TZ_OFFSET_MIN`,与「没配时区的租户」同一把尺子)。
 * 不传就退回「不本地化」的话,两个要显示时刻的渲染器就只能显示 UTC 的 ISO 串 —— 而那正是本页别处都不用的口径。
 * 页面(`AuditTable`)与 CSV 导出都**显式传**租户偏移;这个默认只兜「忘了传」与单测。
 */
export const AUDIT_DETAIL_DEFAULT_TZ_MIN = DEFAULT_TZ_OFFSET_MIN;

/**
 * 详情里的**时刻**只有这一个格式化出口:与审计页「时间」列同一个函数(`siteTime.siteDateTime`,后台 `useAdminTime().dateTime` 也是它)。
 * 存的是 ISO 串;不是有效时刻 → 返回 null,由调用方跳过这一行(不显示「—」、不崩)。
 * 不带时区标签 —— 标签由调用方按「一句话里只写一次」补(`withTz`)。
 */
function momentBare(v: unknown, tzOffsetMin: number): string | null {
  const s = text(v);
  if (s === null) return null;
  const shown = siteDateTime(s, tzOffsetMin);
  return shown === '—' ? null : shown;
}

/** 给一句话补上时区标签(`UTC+8`):看的人能确认按哪个钟切(「显示时间的地方必须能看到它」,`siteTime` 头注)。 */
const withTz = (s: string, tzOffsetMin: number): string => `${s}(${siteTzLabel(tzOffsetMin)})`;

/** 占位:一格里没有内容时显示什么。与列表页「没有值也占位、不整格消失」同一口径。 */
export const EMPTY_DETAIL = '—';

const MAX_VALUE_LEN = 120;
const MAX_LINES = 40;
/** 平铺时最多收多少行(比显示上限大得多,这样「另有 N 项」的 N 是真数,不是「收到上限就停」的数)。 */
const COLLECT_CAP = 400;

// ── 取值小工具 ────────────────────────────────────────────────────────────────

function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function text(v: unknown): string | null {
  if (typeof v === 'string') { const t = v.trim(); return t === '' ? null : t; }
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

function clip(s: string, n = MAX_VALUE_LEN): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n)}…` : one;
}

function yesNo(v: unknown): string | null {
  return v === true ? '是' : v === false ? '否' : null;
}

/** 「最小单位整数串」:只认 `-?\d+`。别的形状(小数 / 带字母)返回 null,由调用方原样显示,不假装是分。 */
function minorDigits(v: unknown): string | null {
  const s = typeof v === 'bigint' ? v.toString() : typeof v === 'number' && Number.isInteger(v) ? String(v) : typeof v === 'string' ? v.trim() : null;
  return s !== null && /^-?\d+$/.test(s) ? s : null;
}

/** 美元分 → `$50.00`。不是整数串就原样显示(不猜)。 */
function usdCents(v: unknown): string | null {
  const d = minorDigits(v);
  if (d !== null) return formatUsdCents(d);
  return text(v);
}

/**
 * 某币种的最小单位整数串 → 带币种的人话。美元 → `$50.00`;别的支持的币种 → `12.5 USDT`;
 * 币种缺失或不认识 → 原样带「最小单位」说明(**不当成分**:1 USDT = 10^6 个最小单位,当成分会差 4 个数量级)。
 */
function minorAmount(v: unknown, currency: unknown): string | null {
  const d = minorDigits(v);
  if (d === null) return text(v);
  const cur = text(currency);
  if (cur === null || cur === ACCOUNT_CURRENCY) return formatUsdCents(d);
  if (isSupportedCurrency(cur)) return `${fromMinorUnits(BigInt(d), cur)} ${cur}`;
  return `${d} ${cur}(最小单位)`;
}

/** 带正负号(调整余额:加 / 扣要一眼分清)。 */
function signed(s: string | null, raw: unknown): string | null {
  if (s === null) return null;
  const d = minorDigits(raw);
  return d !== null && !d.startsWith('-') && d !== '0' ? `+${s}` : s;
}

/** 「订单币种的小数串」:美元用 `formatUsd`,别的币种原样 + 代码。 */
function humanAmount(v: unknown, currency: unknown): string | null {
  const a = text(v);
  if (a === null) return null;
  const cur = text(currency);
  if (cur === null) return a;
  return cur === ACCOUNT_CURRENCY ? formatUsd(a) : `${a} ${cur}`;
}

function lines(...pairs: (readonly [string, string | null | undefined])[]): DetailLine[] {
  const out: DetailLine[] = [];
  for (const [label, value] of pairs) {
    if (value === null || value === undefined || value === '') continue;
    out.push([label, value]);
  }
  return out;
}

/**
 * 审批单的「事项键」显示成什么。**不引 `approvalSpec`**:那个文件带 `node:crypto`(算审批载荷哈希),
 * 而本文件在浏览器里跑 —— 引进来 `next build` 直接失败(实机一进审计页就是红屏 `node:crypto`,
 * `test/clientBundleSafety.test.ts` 钉着这一条)。中文名从零依赖叶子 `approvalLabels` 取(T42):
 * 审批动作的中文名全站只有那一份,`approvalSpec` 的动作清单也是从它取的 —— 每一类事项都显示中文名,
 * 只有叶子里不认识的键(已下线动作留在历史单里)才原样显示键。
 */
function approvalKeyText(v: unknown): string | null {
  const k = text(v);
  return k === null ? null : approvalActionLabel(k);
}

const METHOD_TEXT: Record<string, string> = { crypto: '加密', fiat: '法币' };
const SOURCE_TEXT: Record<string, string> = {
  fiat_confirm: '法币确认到账', crypto_confirm: '加密确认到账', settlement_import: '结算导入', manual: '手工补记',
};
const mapped = (table: Record<string, string>, v: unknown): string | null => {
  const s = text(v);
  return s === null ? null : (Object.prototype.hasOwnProperty.call(table, s) ? table[s] : s);
};

// ── 专用渲染器(只认字段名,不认识的字段一概忽略)───────────────────────────────────

/** 「改前改后」型:`changes[]` 是 `configAudit.ConfigChange` 一族(租户设置 / 平台改租户基础配置 / 六合彩赔率限额)。 */
const changesLines: Renderer = (m) => {
  const changes = Array.isArray(m.changes) ? m.changes.filter(isRec) : [];
  const out: DetailLine[] = [];
  if (m.weakened === true) out.push(['放松管控', '本次改动含放松项(下面标「放松」的几行)']);
  const issue = text(m.issue);
  if (issue) out.push(['期号', issue]);
  for (const c of changes) {
    const label = text(c.label) ?? text(c.path) ?? '(未命名项)';
    const from = text(c.from) ?? '未设';
    const to = text(c.to) ?? '未设';
    out.push([c.weakened === true ? `${label}(放松)` : label, `${from} → ${to}`]);
  }
  if (changes.length === 0) {
    const s = text(m.summary);
    if (s) out.push(['摘要', s]);
  }
  const redacted = Array.isArray(m.redactedPaths) ? m.redactedPaths.map(text).filter((x): x is string => x !== null) : [];
  if (redacted.length > 0) out.push(['已修改(内容不记录)', redacted.join('、')]);
  return out;
};

/** 走 `changesLines` 的动作(详情格那一行优先显示 `summary`)。 */
const CHANGES_ACTIONS: ReadonlySet<string> = new Set(['tenant.update', 'tenant.limits.update', 'tenant.config', 'lottery.saveConfig', 'lottery.setDrawOdds']);

const DEDICATED: Readonly<Record<string, Renderer>> = {
  // ── 人工调整余额 ─────────────────────────────────────────────────────────────
  // 成功:`amount` 是最小单位整数串(可为负 = 扣钱);被拒:`amountInput` 是运营输入的小数原文。
  'user.adjust': (m) => lines(
    ['金额', m.amount !== undefined ? signed(minorAmount(m.amount, m.currency), m.amount) : null],
    ['输入金额', m.amountInput !== undefined ? humanAmount(m.amountInput, m.currency) : null],
    ['原因', text(m.reason)],
    ['操作编号', text(m.opRef)],
  ),

  // ── 人工入账(确认到账 · 手工补记 · 结算导入)──────────────────────────────────
  'deposit.credit': (m) => lines(
    ['来源', mapped(SOURCE_TEXT, m.source)],
    ['充值方式', mapped(METHOD_TEXT, m.method)],
    ['订单金额', humanAmount(m.amount, m.currency)],
    ['实到金额', humanAmount(m.receivedAmount, m.currency)],
    ['折合美元', m.usdCents !== undefined ? usdCents(m.usdCents) : null],
    ['链上哈希', text(m.txHash)],
    ['订单状态', text(m.orderStatus)],
    ['原因', text(m.reason)],
  ),
  'deposit.manualCredit': (m) => lines(
    ['来源', mapped(SOURCE_TEXT, m.source)],
    ['网络', text(m.network)],
    ['到账金额', text(m.amount)],
    ['链上哈希', text(m.txHash)],
    ['收款地址', text(m.toAddress)],
    ['结果', m.result === 'credited' ? '已入账' : text(m.result)],
    ['原因', text(m.reason)],
  ),
  'settlement.import': (m) => lines(
    ['来源', mapped(SOURCE_TEXT, m.source)],
    ['通道', text(m.channel)],
    ['来源文件', text(m.fileSource)],
    ['总笔数', text(m.total)],
    ['原因', text(m.reason)],
  ),
  // ⚠️ 原「settlement.credit」(结算导入逐行入账)专用渲染器已随 `runSettlementImport`
  // 一并删除(T5 第②段,战役「对账优化」,2026-09-25:结算导入改只读核对,不再逐行入账)——
  // 动作键已先一步从 AUDIT_ACTION_LABELS 里退役,历史审计行(若还有)落回未登记动作的通用展示。
  // 与上面「lottery.reverse」(2026-09-22)同一条口径:功能整体下线时,渲染器随动作键一起退役。

  // ── 冲正 ─────────────────────────────────────────────────────────────────────
  'deposit.reverse': (m) => lines(
    ['充值方式', mapped(METHOD_TEXT, m.method)],
    ['冲正金额', humanAmount(m.amount, m.currency)],
    ['原因', text(m.reason)],
  ),
  // ⚠️ 原「lottery.reverse」(六合彩整期冲正)专用渲染器已随该功能整体下线(2026-09-22)一并删除 ——
  // 动作键已先一步从 AUDIT_ACTION_LABELS 里退役,历史审计行(若还有)落回未登记动作的通用展示。

  // ── 提现审核与打款(`amount` 是美元分)────────────────────────────────────────
  'withdrawal.approve': (m) => lines(
    ['提现金额', usdCents(m.amount)],
    ['经风控复核', yesNo(m.riskReviewed)],
    ['链上自动出款', yesNo(m.payout)],
  ),
  'withdrawal.reject': (m) => lines(
    ['提现金额', usdCents(m.amount)],
    ['驳回原因', text(m.reason)],
  ),
  'payout.sent': (m) => lines(['交易哈希', text(m.txHash)]),
  'payout.fail': (m) => lines(['失败原因', text(m.reason)]),

  // ── 审批 ─────────────────────────────────────────────────────────────────────
  'approval.submit': (m) => lines(
    ['申请事项', approvalKeyText(m.actionKey)],
    ['需批准人数', text(m.requiredCount)],
  ),
  'approval.approve': (m) => lines(
    ['已批准', text(m.approvals) !== null && text(m.required) !== null ? `${text(m.approvals)} / ${text(m.required)} 人` : null],
    ['已达标并进入执行', yesNo(m.satisfied)],
  ),
  'approval.reject': (m) => lines(['驳回原因', text(m.reason)]),
  'approval.executed': (m) => lines(['申请事项', approvalKeyText(m.actionKey)]),

  // ── 放松管控保存(改前改后)────────────────────────────────────────────────────
  ...Object.fromEntries([...CHANGES_ACTIONS].map((a) => [a, changesLines])),

  // ── 封号 / 解封 ──────────────────────────────────────────────────────────────
  'user.ban': (m) => banLines(m),
  'user.unban': (m) => banLines(m),

  // ── 操作员重置两步验证 ───────────────────────────────────────────────────────
  'operator.2fa_reset': (m) => lines(
    ['被重置的账号', text(m.email)],
    ['是超级管理员', yesNo(m.wasSuper)],
    ['原因', text(m.reason)],
  ),

  // ── 操作员登录被锁定(`operatorLockAlert.onOperatorLocked` 写:`{ until, via, ip }`)────────────
  // **IP 不进详情**:审计行自己的「来源 IP」列已经有它(`writeAudit` 的 `ip` 字段),再放一遍是同一件事两处说。
  'admin.login_locked': (m, tz) => lines(
    ['锁定到', (() => { const t = momentBare(m.until, tz); return t === null ? null : withTz(t, tz); })()],
    ['锁定原因', lockReasonText(m.via)],
  ),

  // ── 导出审计日志(`api/admin/audit/export` 写:`{ rows, total, window: { from, to }, filters: { … } }`)──
  // **只列设了的筛选条件**(不设的不出现、不写「—」);时间范围按租户时区,与「时间」列同一口径。
  'audit.export': (m, tz) => {
    const w = isRec(m.window) ? m.window : {};
    const f = isRec(m.filters) ? m.filters : {};
    const rows = text(m.rows);
    const total = text(m.total);
    const from = momentBare(w.from, tz);
    const to = momentBare(w.to, tz);
    // `window.to` 为 null = 没有上界(导出的是「从某时刻到导出这一刻」),不是缺字段:写「至今」。时区标签整句只写一次。
    const range = from !== null ? withTz(`${from} ${to !== null ? `至 ${to}` : '至今'}`, tz) : (to !== null ? withTz(`截至 ${to}`, tz) : null);
    const targetType = text(f.targetType);
    const targetId = text(f.targetId);
    const action = text(f.action);
    return lines(
      ['导出条数', rows !== null ? `${rows} 条` : null],
      // 命中数与导出数不同才单列(超上限时接口直接拒绝,所以通常一致)
      ['命中条数', total !== null && total !== rows ? `${total} 条` : null],
      ['时间范围', range],
      ['动作类型', action !== null ? auditActionLabel(action) : null],
      ['操作者', text(f.actor)],
      ['对象类型', targetType],
      ['对象 ID', targetId],
    );
  },

  // ── 收款地址黑名单 ───────────────────────────────────────────────────────────
  'withdrawal.address_block.add': (m) => blockLines(m),
  'withdrawal.address_block.remove': (m) => blockLines(m),
  'withdrawal.address_block': (m) => lines(
    ['玩家', text(m.userId)],
    ['地址类型', text(m.family)],
    ['地址', text(m.address)],
  ),
};

/** 锁号是从哪条路径触发的 → 人话。取 `operatorSecuritySpec.lockViaText`(锁号通知也是它),认不出的值原样显示。 */
function lockReasonText(via: unknown): string | null {
  const v = text(via);
  if (v === null) return null;
  return (LOCK_VIA as readonly string[]).includes(v) ? lockViaText(v as LockVia) : v;
}

function banLines(m: Rec): DetailLine[] {
  return lines(
    ['方式', m.bulk === true ? `批量操作${text(m.batchSize) ? `(本批 ${text(m.batchSize)} 人)` : ''}` : null],
    ['来源', m.via === 'risk' ? '风控告警页' : null],
    ['告警编号', text(m.flagId)],
  );
}

function blockLines(m: Rec): DetailLine[] {
  return lines(
    ['地址类型', text(m.family)],
    ['地址', text(m.address)],
    ['原因', text(m.reason)],
    ['操作人', text(m.operator)],
  );
}

/** 有专用渲染器的动作键(含被拒 / 待审批的基础动作)。给守卫与页面问「这个动作有没有专用渲染」。 */
export const DEDICATED_AUDIT_ACTIONS: readonly string[] = Object.keys(DEDICATED);

// ── 回落:键: 值 的紧凑列表 ─────────────────────────────────────────────────────

function primitiveText(v: unknown): string {
  if (v === null || v === undefined) return EMPTY_DETAIL;
  if (typeof v === 'boolean') return v ? '是' : '否';
  if (typeof v === 'string') return v === '' ? '(空)' : clip(v);
  return clip(String(v));
}

function compactJson(v: unknown): string {
  try { return clip(JSON.stringify(v) ?? String(v)); } catch { return clip(String(v)); }
}

/** 把嵌套对象压成 `a.b: x` 的平铺行;数组:全是简单值就用「、」接,否则压成一行紧凑 JSON。 */
function flattenLines(v: unknown, prefix: string, out: DetailLine[], skip: ReadonlySet<string>, depth = 0): void {
  if (out.length > COLLECT_CAP) return;
  if (isRec(v)) {
    if (depth >= 6) { out.push([prefix, compactJson(v)]); return; }
    for (const [k, child] of Object.entries(v)) {
      if (depth === 0 && skip.has(k)) continue;
      flattenLines(child, prefix ? `${prefix}.${k}` : k, out, skip, depth + 1);
    }
    return;
  }
  if (Array.isArray(v)) {
    if (v.length === 0) { out.push([prefix, '(空)']); return; }
    const simple = v.every((x) => x === null || ['string', 'number', 'boolean'].includes(typeof x));
    out.push([prefix, simple ? clip(v.map(primitiveText).join('、')) : compactJson(v)]);
    return;
  }
  out.push([prefix, primitiveText(v)]);
}

function isEmptyMeta(m: unknown): boolean {
  return m === null || m === undefined || m === '' || (isRec(m) && Object.keys(m).length === 0) || (Array.isArray(m) && m.length === 0);
}

function rawOf(m: unknown): string {
  if (isEmptyMeta(m)) return '';
  if (typeof m === 'string') return m;
  try { return JSON.stringify(m, null, 2); } catch { return String(m); }
}

/** 摘出后缀留痕独有的三个字段,返回开头的行与「基础动作」名。 */
function splitSuffix(action: string, m: Rec): { base: string; head: DetailLine[]; skip: Set<string> } {
  if (action.endsWith(AUDIT_REJECTED_SUFFIX)) {
    return { base: action.slice(0, -AUDIT_REJECTED_SUFFIX.length), head: lines(['被拒原因', text(m.rejectReason)]), skip: new Set(['rejectReason']) };
  }
  if (action.endsWith(AUDIT_PENDING_SUFFIX)) {
    const n = text(m.requiredCount);
    return {
      base: action.slice(0, -AUDIT_PENDING_SUFFIX.length),
      head: lines(['待审批', n !== null ? `需 ${n} 人批准` : '等待批准']),
      skip: new Set(['approvalId', 'requiredCount']),
    };
  }
  return { base: action, head: [], skip: new Set() };
}

/**
 * @param tzOffsetMin 租户时区偏移(分钟)。页面与 CSV 导出都传租户的;不传 = `AUDIT_DETAIL_DEFAULT_TZ_MIN`(平台固定 UTC+8)。
 *   只影响要显示时刻的专用渲染器,其余动作与它无关。
 */
export function renderAuditDetail(action: string, metadata: unknown, tzOffsetMin: number = AUDIT_DETAIL_DEFAULT_TZ_MIN): AuditDetail {
  const raw = rawOf(metadata);
  if (isEmptyMeta(metadata)) return { summary: EMPTY_DETAIL, lines: [], raw, dedicated: false };
  if (!isRec(metadata)) {
    // 字符串 / 数组等非对象的 metadata(历史行里有):原样一行
    const one = typeof metadata === 'string' ? clip(metadata) : compactJson(metadata);
    return { summary: one, lines: [['内容', one]], raw, dedicated: false };
  }

  const { base, head, skip } = splitSuffix(action, metadata);
  const renderer = Object.prototype.hasOwnProperty.call(DEDICATED, base) ? DEDICATED[base] : undefined;

  if (renderer) {
    const body = renderer(metadata, tzOffsetMin);
    const all = [...head, ...body];
    // 「改前改后」型自己带着一句人话(`summary`,由写入方按同一份 changes 生成):详情格那一行就显示它 ——
    // 逐项的「改前 → 改后」在悬停里。否则第一行是「放松管控:本次改动含……」这类说明,真正的内容被挤出可见范围。
    const sentence = CHANGES_ACTIONS.has(base) ? text(metadata.summary) : null;
    if (sentence) {
      return { summary: [...head.map(joinOne), withRelaxLead(sentence, metadata.weakened === true)].join(' · '), lines: all, raw, dedicated: true };
    }
    return { summary: all.length > 0 ? joinLines(all) : EMPTY_DETAIL, lines: all, raw, dedicated: true };
  }

  // 回落:`summary` 是字符串就把它当详情格里那一行(租户配置类的 metadata 自己带着一句人话);其余字段平铺成行。
  const summaryText = text(metadata.summary);
  const rest: DetailLine[] = [];
  flattenLines(metadata, '', rest, new Set([...skip, ...(summaryText ? ['summary'] : [])]));
  const all = [...head, ...(summaryText ? ([['摘要', summaryText]] as DetailLine[]) : []), ...rest];
  const shown = all.length > MAX_LINES ? [...all.slice(0, MAX_LINES), ['…', `另有 ${all.length - MAX_LINES} 项,见原文`] as DetailLine] : all;
  return { summary: summaryText ? [...head.map(joinOne), summaryText].join(' · ') : shown.length > 0 ? joinLines(shown) : EMPTY_DETAIL, lines: shown, raw, dedicated: false };
}

/**
 * 含放松项的那一句前面冠「放松管控:」—— **句子里自己已经说了「放松管控」就不再冠**:
 * 转审批那条 / 经审批生效那条的 `summary` 本来就是「放松管控 1 项:……」「经审批生效的放松管控 1 项:……」,
 * 再冠一次是「放松管控:放松管控 1 项:……」(走查 #10)。判的是句子本身,不是动作名 —— 直接保存那条的
 * `summary` 只有「改前 → 改后」,没有这几个字,仍要冠。
 */
function withRelaxLead(sentence: string, weakened: boolean): string {
  return weakened && !sentence.includes('放松管控') ? `放松管控:${sentence}` : sentence;
}

function joinOne([label, value]: DetailLine): string {
  return `${label}:${value}`;
}

function joinLines(ls: readonly DetailLine[]): string {
  return ls.map(joinOne).join(' · ');
}
