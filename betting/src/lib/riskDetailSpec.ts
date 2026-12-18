// 风控告警页的**展示口径**(2026-09-19 批 2 · T24,PRD `docs/prd/2026-09-18-risk-case-model.md` §3.3,盘点 D-310 ①):
// 详情字段表与它的渲染(本文件主体),以及「持续」列那一格的文案(文件末尾)。
// 页面只负责画,不许再自己拼字符串 —— 各写一遍的形态是同一条标记在不同地方长得不一样。
//
// 纯层:无 IO、无 `server-only` —— 风控告警页是**客户端组件**,直接引它。
//
// ── 为什么要有这张表 ────────────────────────────────────────────────────────
// 改前告警页那一格把 `detail` 逐项拼成「英文键: 原始值」:运营看到的是
// `thresholdUsd: 100 · amount: 25000`(分!)· `sides: ["BIG","SMALL"]`。
// 三件事一次都做不到:读不出这是多少钱、读不出这几个英文键是什么、
// 对冲告警最要紧的「谁和谁、押哪两面、各多少钱」被排在一串代码后面看不见。
//
// ── 这张表管什么 ────────────────────────────────────────────────────────────
// 每种 `RiskFlagType` 登记它的 `detail` 里**要给运营看的键** → 中文名 + 格式,
// 并标出哪几个是「一眼要看的」(`lead`,直接展开在格子里),其余进悬停 / 展开。
// `Record<RiskFlagType, …>` 按类型穷举:**登记表加一种类型而这里没排,编译不过**
// —— 与中文名、种类登记同一个模式。
//
// ⚠️ 键名是对着**每种类型的真实写入处**逐个核出来的,不是照着字段名猜的:
// `risk.ts` 各 `raiseFlag` 调用点 · `manualDepositRun.raiseManualCreditFlag` ·
// `unanchoredCredit.noteUnanchoredCredit` · `risk.raiseNegativeBalanceFlag` ·
// `withdrawals.ts` 的出款争用 · `lotteryHedge.buildHedgeAlert`。
// **金额键的单位每处不同**(有的是美元数、有的是最小单位字符串、有的带 ` USD` 后缀),
// 所以格式要逐键写,不能按键名猜 —— 喂错的形态是 `$820,530.00` 而不是报错。
//
// ── 没登记的键不许消失 ──────────────────────────────────────────────────────
// 将来新增而漏登记的键、老数据带着的别的键,一律按**键名原样**进展开区(不进格子)。
// 消失的话,下一个人看不出这条标记还带着别的事实。

import { formatUsd, formatUsdCents, fromMinorUnits } from './money';
import { RISK_TYPE_LABELS, type RiskFlagType } from './riskTypeLabels';

/** 一个详情键的显示格式。**喂错的形态是数字大一百倍,不是报错** —— 逐键写清。 */
export type RiskDetailFormat =
  /** 值是**最小单位(分)**的美元(字符串 / 数字 / BigInt)→ `$250.00`。 */
  | 'usdCents'
  /** 值是**美元数**(`usd: 150.5` 这种 number,或小数串)→ `$150.50`。 */
  | 'usdAmount'
  /** 值是旧写法的 `"250.00 USD"`(`manual_credit` 那一处)→ 取出数字走同一个外壳。 */
  | 'usdSuffixed'
  /** 值是某币种的最小单位,币种在同一份 detail 的另一个键里(`currencyKey`)→ `250.00 USDT`。 */
  | 'minorUnits'
  /** 计数 / 阈值这类整数。 */
  | 'int'
  /** 百分比数(值 `80` → `80%`)。 */
  | 'percent'
  /** ISO 时刻串 → **租户时区**(格式化器由调用方给,不是浏览器时区;ADR-42)。 */
  | 'time'
  /** 布尔 → 是 / 否。 */
  | 'bool'
  /** 原样显示的文字。 */
  | 'text'
  /** 字符串数组 → 用「、」连起来。 */
  | 'list'
  /** 英文代码 → 中文(`values` 给映射,认不出的原样显示)。 */
  | 'enum'
  /** 对冲告警专用:`accounts` / `sides` / `amounts` 三组**逐位对齐**成「谁 押哪面 多少钱」。 */
  | 'hedgePair'
  /** 活动稽核专用:`[{ ruleId, ruleName }]` → 规则名连起来。 */
  | 'ruleNames';

export interface RiskDetailField {
  /** `detail` 里的键名。 */
  key: string;
  /** 运营看得懂的中文名。 */
  label: string;
  format: RiskDetailFormat;
  /** 直接展开在列表格子里(其余只进悬停 / 展开)。 */
  lead?: boolean;
  /**
   * 在格子里**不写中文名**,只写值。给「值本身已经自解释」的那一条用 ——
   * 当前只有对冲告警:格子宽度是按实机量出来定的(320),一个「两边 」前缀就要吃掉约 36px,
   * 而那点宽度正好是 B 那一侧的金额(roadmap D-306 ② 要的就是 A / B 都扫得见)。
   * 展开区里仍然带中文名。
   */
  leadNoLabel?: boolean;
  /** `minorUnits` 用:币种在 detail 的哪个键里。 */
  currencyKey?: string;
  /** `enum` 用:代码 → 中文。 */
  values?: Readonly<Record<string, string>>;
  /**
   * 这一条顺带**吃掉**的其它键(`hedgePair` 读 sides / amounts)。
   * 不写的话它们会被当成「没登记的键」在展开区再出现一次(而且是原始 JSON)。
   */
  consumes?: readonly string[];
}

/**
 * **只作提现复核原因、不建风控标记**的两种类型(`risk.ts` 里没有它们的 `raiseFlag` 调用点)。
 * 它们在下表里登记成空数组 —— 空登记只许出现在这里,守卫两个方向都钉着
 * (别的类型不许空 · 这两种不许突然有字段了还留在这张名单里)。
 */
export const RISK_TYPES_WITHOUT_FLAG: readonly RiskFlagType[] = ['risk_eval_error', 'high_risk_user'];

const HEDGE_AMOUNTS = 'amounts';
const HEDGE_SIDES = 'sides';

/** 每种告警类型的详情字段。**按类型穷举,漏一种编译不过。** */
export const RISK_DETAIL_FIELDS: Readonly<Record<RiskFlagType, readonly RiskDetailField[]>> = {
  // ── 行为型 ────────────────────────────────────────────────────────────────
  // `evaluateBetRisk`:{ usd(美元数), currency, amount(最小单位串) }
  large_bet: [
    { key: 'usd', label: '投注额', format: 'usdAmount', lead: true },
    { key: 'currency', label: '币种', format: 'text' },
    { key: 'amount', label: '原始金额', format: 'minorUnits', currencyKey: 'currency' },
  ],
  // `evaluateBetRisk`:{ betsLastMinute, threshold }
  bet_velocity: [
    { key: 'betsLastMinute', label: '近一分钟注数', format: 'int', lead: true },
    { key: 'threshold', label: '阈值', format: 'int', lead: true },
  ],
  // `evaluateDepositRisk`:{ usd(美元数), currency, amount(最小单位串) }
  large_deposit: [
    { key: 'usd', label: '充值额', format: 'usdAmount', lead: true },
    { key: 'currency', label: '币种', format: 'text' },
    { key: 'amount', label: '原始金额', format: 'minorUnits', currencyKey: 'currency' },
  ],
  // `evaluateDepositRisk`:{ depositsToday, threshold }
  deposit_velocity: [
    { key: 'depositsToday', label: '今日充值笔数', format: 'int', lead: true },
    { key: 'threshold', label: '阈值', format: 'int', lead: true },
  ],
  // `evaluateWithdrawalRisk`:{ usd(美元数), currency, amount(最小单位串), withdrawalId }
  large_withdrawal: [
    { key: 'usd', label: '提现额', format: 'usdAmount', lead: true },
    { key: 'currency', label: '币种', format: 'text' },
    { key: 'amount', label: '原始金额', format: 'minorUnits', currencyKey: 'currency' },
    { key: 'withdrawalId', label: '提现单号', format: 'text' },
  ],
  // `evaluateWithdrawalRisk`:{ note, withdrawalId }
  rapid_withdrawal: [
    { key: 'note', label: '判定', format: 'text', lead: true },
    { key: 'withdrawalId', label: '提现单号', format: 'text' },
  ],
  // `evaluateWithdrawalRisk` + `passThroughWagered`:金额键全是**最小单位字符串**。
  pass_through: [
    { key: 'depositedCents', label: '窗口内充值', format: 'usdCents', lead: true },
    { key: 'wageredCents', label: '其中已投注', format: 'usdCents', lead: true },
    { key: 'minWagerRatioPct', label: '要求投注比例', format: 'percent', lead: true },
    { key: 'windowHours', label: '统计窗口(小时)', format: 'int' },
    { key: 'selfVoidedCents', label: '自研未结算 / 已作废', format: 'usdCents' },
    { key: 'providerRefundedCents', label: '三方已退款', format: 'usdCents' },
    { key: 'lotteryCanceledOrVoidedCents', label: '六合彩撤单 / 作废', format: 'usdCents' },
    { key: 'withdrawalId', label: '提现单号', format: 'text' },
  ],
  // `evaluateWithdrawalRisk` 的拆单那一条(`splitWithdrawalSpec.judgeSplitWithdrawal`):笔数 / 阈值 / 窗口都是整数。
  // 「N 笔 / M 小时」直接展开在格子里 —— 运营扫一眼就读得出「M 小时内提了 N 笔(阈值 K 笔)」。
  split_withdrawal: [
    { key: 'count', label: '窗口内提现笔数(含本笔)', format: 'int', lead: true },
    { key: 'windowHours', label: '统计窗口(小时)', format: 'int', lead: true },
    { key: 'minCount', label: '转人工阈值(笔)', format: 'int' },
    { key: 'withdrawalId', label: '提现单号', format: 'text' },
  ],
  // `evaluateMultiAccount` / `scanMultiAccount`:后者不带 sharedWithdrawalAddress / selfReferral。
  multi_account: [
    { key: 'count', label: '关联账户数', format: 'int', lead: true },
    { key: 'accounts', label: '关联账户', format: 'list', lead: true },
    { key: 'ip', label: '共用 IP', format: 'text' },
    { key: 'matchUa', label: '同时要求同设备', format: 'bool' },
    { key: 'sharedWithdrawalAddress', label: '共用提现地址', format: 'bool' },
    { key: 'selfReferral', label: '互为推广关系', format: 'bool' },
  ],
  // `buildHedgeAlert`:accounts / sides / amounts 三组**逐位对应 A、B**(`test/lotteryHedgeAlert.test.ts` 钉着)。
  // 三组合成一句直接展开在格子里 —— 运营扫一眼列表就要判断得出要不要处理(roadmap D-306 ②)。
  hedge_betting: [
    { key: 'accounts', label: '两边', format: 'hedgePair', lead: true, leadNoLabel: true, consumes: [HEDGE_SIDES, HEDGE_AMOUNTS] },
    { key: 'drawId', label: '期号', format: 'text' },
    { key: 'play', label: '玩法', format: 'text' },
    { key: 'sharedWithdrawalAddress', label: '共用提现地址', format: 'bool' },
    { key: 'why', label: '为什么是问题', format: 'text' },
  ],

  // ── 事件型 ────────────────────────────────────────────────────────────────
  // `bigWinVerdict`:{ payoutUsd(**美元数**,整数), source, currency }
  big_win: [
    { key: 'payoutUsd', label: '中奖金额', format: 'usdAmount', lead: true },
    { key: 'source', label: '来源', format: 'text', lead: true },
    { key: 'currency', label: '币种', format: 'text' },
  ],
  // `evaluateChargebackRisk`:{ chargebacks }
  chargeback: [
    { key: 'chargebacks', label: '退单 / 冲正笔数', format: 'int', lead: true },
  ],
  // `raiseBonusLeakFlag`:{ leakedCents(最小单位串), source, refKey }
  bonus_leak: [
    { key: 'leakedCents', label: '已兑付奖金', format: 'usdCents', lead: true },
    { key: 'source', label: '来源', format: 'text', lead: true },
    { key: 'refKey', label: '关联单号', format: 'text' },
  ],
  // `markPromoReview`:{ withdrawalId, rules: [{ ruleId, ruleName }], note }
  promo_review: [
    { key: 'note', label: '稽核原因', format: 'text', lead: true },
    { key: 'rules', label: '活动规则', format: 'ruleNames', lead: true },
    { key: 'withdrawalId', label: '提现单号', format: 'text' },
  ],
  // 只作提现复核原因,不建标记(见 `RISK_TYPES_WITHOUT_FLAG`)。
  risk_eval_error: [],
  high_risk_user: [],
  // `raiseManualCreditFlag`:金额是旧写法 `"250.00 USD"`;method / network / txHash / batchId
  // 等按来源不同各带几个(四处调用点形状不一,少的那几个不显示,不是漏)。
  manual_credit: [
    { key: 'amountUsd', label: '入账金额', format: 'usdSuffixed', lead: true },
    { key: 'reason', label: '原因', format: 'text', lead: true },
    {
      key: 'source', label: '来源', format: 'enum',
      values: {
        fiat_confirm: '确认到账(法币)', crypto_confirm: '确认到账(加密)',
        settlement_import: '结算导入', manual: '手工补记',
      },
    },
    { key: 'by', label: '操作人', format: 'text' },
    { key: 'orderId', label: '充值单号', format: 'text' },
    { key: 'method', label: '充值方式', format: 'text' },
    { key: 'network', label: '链', format: 'text' },
    { key: 'txHash', label: '链上哈希', format: 'text' },
  ],
  // `withdrawals.ts` 出款争用:{ transactionId, note, txHash, occupierId }
  payout_transfer_contested: [
    { key: 'note', label: '说明', format: 'text', lead: true },
    { key: 'transactionId', label: '本笔提现单号', format: 'text' },
    { key: 'txHash', label: '链上哈希', format: 'text' },
    { key: 'occupierId', label: '占用该转账的提现单', format: 'text' },
  ],
  // `noteUnanchoredCredit`:金额键是最小单位串。
  unanchored_credit: [
    { key: 'amountCents', label: '本笔入账', format: 'usdCents', lead: true },
    { key: 'reason', label: '对方给的理由', format: 'text', lead: true },
    { key: 'provider', label: '供应商', format: 'text' },
    { key: 'txRef', label: '对方交易号', format: 'text' },
    { key: 'day', label: '归属日', format: 'text' },
    { key: 'dayTotalCents', label: '当日累计', format: 'usdCents' },
    { key: 'overPerTx', label: '超单笔上限', format: 'bool' },
    { key: 'overPerDay', label: '超单日上限', format: 'bool' },
  ],
  // `raiseNegativeBalanceFlag`:三个金额键都是最小单位串(`balanceCents` 是负数)。
  negative_balance: [
    { key: 'debtCents', label: '欠款', format: 'usdCents', lead: true },
    { key: 'balanceCents', label: '当前余额', format: 'usdCents' },
    { key: 'thresholdCents', label: '告警阈值', format: 'usdCents' },
    { key: 'source', label: '来源', format: 'text' },
    { key: 'refKey', label: '关联单号', format: 'text' },
  ],
  // `raiseVoidedRoundCreditFlag`:{ provider, gameCode, roundRef, verb, cents(最小单位串), voidedAt(ISO), cause }
  voided_round_credit: [
    { key: 'cents', label: '对方想入账', format: 'usdCents', lead: true },
    { key: 'roundRef', label: '局号', format: 'text', lead: true },
    { key: 'provider', label: '供应商', format: 'text' },
    { key: 'gameCode', label: '游戏', format: 'text' },
    { key: 'verb', label: '对方的动作', format: 'text' },
    { key: 'voidedAt', label: '作废时间', format: 'time' },
    {
      key: 'cause', label: '这一局怎么没的', format: 'enum',
      values: { manual_void: '我方人工作废', provider_cancelled: '对方自己取消过' },
    },
  ],
};

/** 渲染要用的、纯层给不出的东西。时间**按租户时区**,由调用方给(后台页传 `useAdminTime().dateTime`)。 */
export interface RiskDetailFormatters {
  dateTime(v: string): string;
}

export interface RiskDetailRow {
  label: string;
  value: string;
}

export interface RiskDetailView {
  /** 直接展开在列表格子里的一行;什么都没有时是「—」。 */
  lead: string;
  /** 悬停 / 展开里的全部事实(登记过的在前,没登记的按键名原样排在后面)。 */
  rows: readonly RiskDetailRow[];
}

/** 列表格子里 lead 之间的分隔符(与悬停里的行分隔无关)。 */
const LEAD_SEP = ' · ';
export const RISK_DETAIL_EMPTY = '—';

function asArray(v: unknown): unknown[] | null {
  return Array.isArray(v) ? v : null;
}

function fmtUsdCentsValue(v: unknown): string | null {
  if (typeof v === 'bigint') return formatUsdCents(v);
  if (typeof v === 'number' && Number.isFinite(v)) return formatUsdCents(Math.trunc(v));
  if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return formatUsdCents(v.trim());
  return null;
}

function fmtMinorUnits(v: unknown, currency: unknown): string | null {
  const code = typeof currency === 'string' && currency ? currency : null;
  if (!code) return null;
  const raw = typeof v === 'bigint' ? v.toString() : typeof v === 'number' ? String(Math.trunc(v)) : typeof v === 'string' ? v.trim() : '';
  if (!/^-?\d+$/.test(raw)) return null;
  try {
    return `${fromMinorUnits(BigInt(raw), code)} ${code}`;
  } catch {
    return null;
  }
}

/** 对冲告警:三组数逐位对齐成「谁 押哪面 多少钱」。少一组就只拼拿得到的那几样,不编数。 */
function fmtHedgePair(detail: Record<string, unknown>): string | null {
  const accounts = asArray(detail.accounts);
  if (!accounts || accounts.length === 0) return null;
  const sides = asArray(detail[HEDGE_SIDES]) ?? [];
  const amounts = asArray(detail[HEDGE_AMOUNTS]) ?? [];
  const parts = accounts.map((who, i) => {
    const side = sides[i];
    const amount = fmtUsdCentsValue(amounts[i]);
    return [String(who), side == null ? null : `押 ${String(side)}`, amount].filter(Boolean).join(' ');
  });
  return parts.join(' / ');
}

function fmtRuleNames(v: unknown): string | null {
  const rules = asArray(v);
  if (!rules || rules.length === 0) return null;
  const names = rules.map((r) => {
    if (r && typeof r === 'object' && 'ruleName' in r) {
      const n = (r as { ruleName?: unknown }).ruleName;
      if (typeof n === 'string' && n) return n;
    }
    return null;
  }).filter((n): n is string => n !== null);
  return names.length ? names.join('、') : null;
}

/** 一个登记字段的显示值;**没值就返回 null**(不编一个出来,也不占位)。 */
function fieldValue(
  f: RiskDetailField, detail: Record<string, unknown>, fmt: RiskDetailFormatters,
): string | null {
  if (f.format === 'hedgePair') return fmtHedgePair(detail);
  const v = detail[f.key];
  if (v === null || v === undefined || v === '') return null;
  switch (f.format) {
    case 'usdCents':
      return fmtUsdCentsValue(v);
    case 'usdAmount': {
      if (typeof v !== 'number' && typeof v !== 'string') return null;
      if (typeof v === 'number' && !Number.isFinite(v)) return null;
      return formatUsd(v);
    }
    case 'usdSuffixed': {
      const m = /^(-?\d+(?:\.\d+)?)/.exec(String(v).trim());
      return m ? formatUsd(m[1]) : String(v);
    }
    case 'minorUnits':
      return fmtMinorUnits(v, f.currencyKey ? detail[f.currencyKey] : null);
    case 'int': {
      const n = typeof v === 'bigint' ? Number(v) : Number(v);
      return Number.isFinite(n) ? n.toLocaleString('en-US') : String(v);
    }
    case 'percent': {
      const n = Number(v);
      return Number.isFinite(n) ? `${n}%` : String(v);
    }
    case 'time':
      return fmt.dateTime(String(v));
    case 'bool':
      return v === true ? '是' : v === false ? '否' : String(v);
    case 'list': {
      const arr = asArray(v);
      if (!arr) return String(v);
      const items = arr.map((x) => String(x)).filter((x) => x !== '');
      return items.length ? items.join('、') : null;
    }
    case 'enum':
      return f.values?.[String(v)] ?? String(v);
    case 'ruleNames':
      return fmtRuleNames(v);
    case 'text':
    default:
      return typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
}

/** 没登记的键:**按键名原样**进展开区(值是对象就原样 JSON)。 */
function rawValue(v: unknown): string {
  if (v === null || v === undefined) return '—';
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

/**
 * 风控告警详情 → 「格子里一行 + 展开区若干行」。**页面只负责画,不许再自己拼键值对。**
 *
 * @param type 告警类型(库里可能有登记表里没有的历史类型 —— 那时全部键走原样兜底)。
 */
export function renderRiskDetail(
  type: string,
  detail: Record<string, unknown> | null | undefined,
  fmt: RiskDetailFormatters,
): RiskDetailView {
  const d = detail && typeof detail === 'object' ? detail : {};
  const keys = Object.keys(d);
  const registered = Object.prototype.hasOwnProperty.call(RISK_DETAIL_FIELDS, type)
    ? RISK_DETAIL_FIELDS[type as RiskFlagType]
    : null;

  if (!registered) {
    // 登记表里没有这个类型(历史 / 已退役):全部键原样,格子里也按原样显示 ——
    // 消失的话运营连"这条标记带着什么"都看不到。
    const rows = keys.map((k) => ({ label: k, value: rawValue(d[k]) }));
    return { lead: rows.length ? rows.map((r) => `${r.label}: ${r.value}`).join(LEAD_SEP) : RISK_DETAIL_EMPTY, rows };
  }

  const used = new Set<string>();
  const rows: RiskDetailRow[] = [];
  const lead: string[] = [];
  for (const f of registered) {
    used.add(f.key);
    for (const c of f.consumes ?? []) used.add(c);
    const value = fieldValue(f, d, fmt);
    if (value === null) continue;
    rows.push({ label: f.label, value });
    if (f.lead) lead.push(f.leadNoLabel ? value : `${f.label} ${value}`);
  }
  // 没登记的键排在后面,按键名原样 —— 不许消失,也不许挤进格子。
  for (const k of keys) {
    if (used.has(k)) continue;
    rows.push({ label: k, value: rawValue(d[k]) });
  }
  return { lead: lead.length ? lead.join(LEAD_SEP) : RISK_DETAIL_EMPTY, rows };
}

// ── 「持续」列的文案口径 ─────────────────────────────────────────────────────
//
// 告警页多一列「持续」:行为型案件显示「首次 → 最近一次」,事件型一律占位「—」。
// **按类型的种类判(`RISK_CASE_KIND`),不按 `lastHitAt` 是不是空判** —— 空只说明
// 这个案件还没被累加过(或是批 2 之前的存量行),不说明它不是案件。
//
// 「距今多久」的毫秒数由**服务端**给(`adminRiskList` 里那段注释写明了为什么)。
//
// ⚠️ 措辞与服务状况页那份 `ago` **刻意各写各的**,不共用:那边说的是常驻进程的心跳
// (有「从未」这一档),这里说的是案件从建立到最近一次命中(不可能「从未」)。
// 共用的是另一半 ——「服务端算毫秒、客户端只格式化」那条口径,两处同源。

/** 距今多久的人话。只给这一列用(与服务状况页的心跳措辞刻意不同,见上)。 */
export function riskAgoText(ms: number): string {
  if (ms < 60_000) return '刚刚';
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)} 分钟前`;
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)} 小时前`;
  return `${Math.floor(ms / 86_400_000)} 天前`;
}

/**
 * 「持续」列那一格的文字。**一格里永远只有一段文字**(有值两段用箭头连,没值占位「—」)——
 * 元素数量随数据变是「整页看着乱」的头号根因(admin-design)。
 *
 * @param behavior 这一类是不是行为型(`riskTypeLabels.isBehaviorFlagType`)。
 * @param lastHitAgoMs 最近一次命中距今毫秒;**空时回落首次**(PRD §3.3),于是两段相同 ——
 *        那正是「建了之后再没命中过」看起来该有的样子,不用另编一句话。
 *
 * **首末文字相同时只写一段**(2026-09-18,战役「风控与审计整改」T-tw78 #35)。判的是
 * `riskAgoText` **格式化之后的文字**是不是一样,不是毫秒是不是相等 —— 61 秒与 90 秒的
 * 原始毫秒不同,但都渲成「1 分钟前」,两段一起显示只是同一句话说了两遍,没有信息量。
 */
export function riskCaseDurationText(
  behavior: boolean, createdAgoMs: number, lastHitAgoMs: number | null,
): string {
  if (!behavior) return RISK_DETAIL_EMPTY;
  const first = riskAgoText(createdAgoMs);
  const last = riskAgoText(lastHitAgoMs ?? createdAgoMs);
  return first === last ? first : `${first} → ${last}`;
}

/** 登记表自己的完整性:每种登记过中文名的类型都要有一条详情登记(守卫与这里共用)。 */
export function riskTypesMissingDetailSpec(): string[] {
  return Object.keys(RISK_TYPE_LABELS).filter(
    (t) => !Object.prototype.hasOwnProperty.call(RISK_DETAIL_FIELDS, t),
  );
}
