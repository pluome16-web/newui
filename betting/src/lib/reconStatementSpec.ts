/**
 * 结算导入(流水文件核对)· 判定纯层(T5 第②段,战役「对账优化」)。
 * 无 IO、无 `server-only` —— 单测直接喂真实数据形状跑;服务层 `reconStatementImport.ts` 只把
 * 结论落库,不重判一遍。PRD `docs/prd/2026-09-22-reconciliation-system.md` §3.8。
 *
 * PO 定了(D-414 ④):流水只做**只读核对**,逐行标结果,对不上的进差错台,**一分不入账**。
 *
 * 键 = 行里的单号 / 付款参考 ↔ 本租户全部法币订单(`method: 'FIAT'`,含 SGPay 单)的 `id` 或 `payerRef`。
 * 金额比较**复用 `manualDepositSpec.fiatCreditUsd`**(SGPay 判金额不符时用的同一份取值)——
 * 不许另写一套换算,否则「结算导入说不符,SGPay 反查说符」两处口径各算一遍。
 */
import { fiatCreditUsd, type FiatOrderForCredit } from './manualDepositSpec';
import { toMinorUnits, fromMinorUnits, ACCOUNT_CURRENCY } from './money';
import { candidateWindowMs } from './reconRuleRegistry';

export type StatementOutcome = 'MATCHED' | 'AMOUNT_MISMATCH' | 'AWAITING_CREDIT' | 'SUSPENSE' | 'DOUBLE_CLAIM';

/** 会落进差错单细类的四种(MATCHED 不开差错单)。 */
export type StatementExceptionKind = 'amount_diff' | 'awaiting_credit' | 'suspense' | 'double_claim';

export function statementExceptionKindOf(outcome: Exclude<StatementOutcome, 'MATCHED'>): StatementExceptionKind {
  switch (outcome) {
    case 'AMOUNT_MISMATCH': return 'amount_diff';
    case 'AWAITING_CREDIT': return 'awaiting_credit';
    case 'SUSPENSE': return 'suspense';
    case 'DOUBLE_CLAIM': return 'double_claim';
  }
}

/**
 * 一行对不上的流水开 / 复现哪张差错单的**事实键**(`ReconException.dedupeKey`)。**唯一一份** ——
 * 导入落库(`reconStatementImport.ts`)按它建单 / 复现,「法币渠道对账」页历史批次明细
 * (`api/admin/settlements/[id]/lines`,T11a)按它反查每行挂在哪张单上。两边各拼一遍字符串,
 * 哪天改了一边,明细里的「关联差错单」就静默指错 / 变空。
 *
 * 为什么明细不直接读 `ReconException.settlementLineId`:那一列只记**开单时**的第一行;同一件事被后来的
 * 批次复现时只加计数,后来那一行在库里找不到任何指向它的列 —— 只有事实键两边都算得出来。
 */
export function statementExceptionDedupeKey(line: {
  outcome: Exclude<StatementOutcome, 'MATCHED'>; matchedOrderId: string | null;
  channel: string; reference: string; currency: string; amount: string;
}): string {
  return line.matchedOrderId
    ? `D08:${statementExceptionKindOf(line.outcome)}:${line.matchedOrderId}`
    : `D08:suspense:${line.channel}:${line.reference || 'none'}:${line.currency}:${line.amount}`;
}

/** 订单未入账、但已经不是「等一等就好」的两档 —— 找不到订单、或订单状态异常,都归挂账。 */
const SUSPENSE_ORDER_STATUSES = ['FAILED', 'REVERSED'] as const;
/** 订单还没走到能核对金额的地步:提示运营去「确认到账」入口,不进这条只读核对的比较。 */
const AWAITING_CREDIT_STATUSES = ['CREATED', 'CONFIRMING', 'EXPIRED'] as const;

export interface StatementLineInput {
  /** 纯层用它把结果映射回具体这一行;服务层传 `SettlementLine.id`。 */
  id: string;
  reference: string;
  amount: string;
  currency: string;
  /**
   * 流水行发生时刻,用于挂账候选的「时间窗 ±30 分钟」。**当前解析格式不带这一列**
   * (`reference,amount,currency` 三列,见 `ReconciliationClient.tsx`),留空 = 不参与候选匹配,
   * 是为将来带时间戳的格式(如 SGPay 账单)预留的口子,不是死代码 —— 纯层与服务层都按「有就用,没有就跳过」写。
   */
  occurredAt?: Date | null;
}

export interface StatementOrderInput {
  id: string;
  payerRef: string | null;
  status: string; // DepositOrderStatus
  requestedAmount: string;
  requestedCurrency: string;
  metadata: unknown; // sgpay 锁定牌价从这里读(fiatCreditUsd 内部处理)
  channel: string;
  createdAt: Date;
  /** CREDITED 单已经入账的美元分 —— 这条只读核对比的就是它(见文件头「金额比较」说明)。 */
  creditedUsdCents: bigint;
}

export interface StatementCandidates {
  orderIds: string[];
  /** 恰好一个候选。UI/服务层只在这个为 true 时把它当「建议」显示,绝不自动认领。 */
  unique: boolean;
  /** 零候选,或本来就没找候选(行无时间)时,给运营看的一句话。 */
  reason?: string;
}

export interface StatementLineResult {
  lineId: string;
  outcome: StatementOutcome;
  matchedOrderId: string | null;
  /** 订单快照的状态(挂账 / 重复认领时给差错单用)。 */
  orderStatus: string | null;
  /**
   * 我方(已入账美元分)− 对方(流水换算美元分)。正 = 平台多出,负 = 平台损失
   * ——与 `reconExceptionSpec.ts`「差额正负约定」同一口径。只有 `AMOUNT_MISMATCH` 有意义。
   */
  diffUsdCents: bigint | null;
  /** 给结果展示 / 差错单快照用的一句话。 */
  reason: string | null;
  /** 同一分组(多对一)里其它行的 id,不含自己。 */
  groupLineIds: string[];
  /** 仅「找不到订单」时有,挂账候选建议。 */
  candidates: StatementCandidates | null;
}

export interface MatchStatementLinesInput {
  lines: StatementLineInput[];
  /** 本批次渠道,候选匹配「同通道」用。 */
  channel: string;
  /** 本租户全部法币订单(含 SGPay),用于按引用匹配、也用于挂账候选池。 */
  orders: StatementOrderInput[];
  /** 已被更早批次里 MATCHED / AMOUNT_MISMATCH 的行认领的订单 id。 */
  claimedOrderIds: ReadonlySet<string>;
}

function amountsEqual(a: { amount: string; currency: string }, b: { amount: string; currency: string }): boolean {
  if (a.currency !== b.currency) return false;
  try {
    return toMinorUnits(a.amount, a.currency) === toMinorUnits(b.amount, b.currency);
  } catch {
    return false;
  }
}

function findCandidates(
  line: StatementLineInput, orders: readonly StatementOrderInput[], channel: string,
): StatementCandidates {
  if (!line.occurredAt) {
    return { orderIds: [], unique: false, reason: '流水行未带时间,无法按时间窗匹配候选' };
  }
  // 候选时间窗**每次调用现读** D08 的规则登记表(T6ab 第②段,`reconRuleRegistry.ts`),
  // 不缓存成模块级常量 —— 缓存的话登记表改了值不会生效,「改配置」就成了假配置面。
  // 与 `reconStatementImport.ts` 拉候选池的窗口必须是同一个数字,否则会出现「候选池比
  // 纯层判定的窗口窄,漏掉本该判进候选的订单」这种两处口径各算一遍的形态。
  const windowMs = candidateWindowMs('D08');
  const t = line.occurredAt.getTime();
  const matches = orders.filter((o) => o.channel === channel
    && amountsEqual({ amount: o.requestedAmount, currency: o.requestedCurrency }, { amount: line.amount, currency: line.currency })
    && Math.abs(o.createdAt.getTime() - t) <= windowMs);
  if (matches.length === 0) {
    return { orderIds: [], unique: false, reason: `按金额相等 + 时间窗 ±${Math.round(windowMs / 60000)} 分钟 + 同通道没找到候选订单` };
  }
  return { orderIds: matches.map((m) => m.id), unique: matches.length === 1 };
}

/** 多行合计(同币种):BigInt 最小单位相加,换算失败(格式不对 / 不支持的币种)显式报错,调用方决定怎么归类。 */
function sumGroupAmount(group: readonly { amount: string; currency: string }[]): { ok: true; amount: string; currency: string } | { ok: false; reason: string } {
  const currency = group[0].currency;
  if (group.some((l) => l.currency !== currency)) return { ok: false, reason: '同一订单被匹配到的多行流水币种不一致' };
  try {
    const sum = group.reduce((acc, l) => acc + toMinorUnits(l.amount, l.currency), 0n);
    return { ok: true, amount: fromMinorUnits(sum, currency), currency };
  } catch {
    return { ok: false, reason: '金额无法换算(格式不对或该币种没有汇率)' };
  }
}

interface Resolved { line: StatementLineInput; order: StatementOrderInput | null; ambiguous: boolean }

function resolveOrder(line: StatementLineInput, orderById: Map<string, StatementOrderInput>, orderByPayerRef: Map<string, StatementOrderInput[]>): Resolved {
  if (!line.reference) return { line, order: null, ambiguous: false };
  const byId = orderById.get(line.reference);
  if (byId) return { line, order: byId, ambiguous: false };
  const byRef = orderByPayerRef.get(line.reference);
  if (byRef && byRef.length === 1) return { line, order: byRef[0], ambiguous: false };
  if (byRef && byRef.length > 1) return { line, order: null, ambiguous: true }; // 付款参考撞了多张订单,判不了 —— 不当「唯一匹配」用
  return { line, order: null, ambiguous: false };
}

/**
 * 逐行核对。**不查库**——订单候选池与已认领订单集合都由服务层查好传进来。
 */
export function matchStatementLines(input: MatchStatementLinesInput): StatementLineResult[] {
  const orderById = new Map(input.orders.map((o) => [o.id, o]));
  const orderByPayerRef = new Map<string, StatementOrderInput[]>();
  for (const o of input.orders) {
    if (!o.payerRef) continue;
    const arr = orderByPayerRef.get(o.payerRef) ?? [];
    arr.push(o);
    orderByPayerRef.set(o.payerRef, arr);
  }

  const resolved = input.lines.map((line) => resolveOrder(line, orderById, orderByPayerRef));

  // 按解析出的订单分组(多对一):同一订单被多行匹配到,合计后再比金额。
  const groups = new Map<string, Resolved[]>();
  for (const r of resolved) {
    if (!r.order) continue;
    const arr = groups.get(r.order.id) ?? [];
    arr.push(r);
    groups.set(r.order.id, arr);
  }

  const results: StatementLineResult[] = [];

  for (const r of resolved) {
    const { line } = r;

    if (!r.order) {
      results.push({
        lineId: line.id, outcome: 'SUSPENSE', matchedOrderId: null, orderStatus: null, diffUsdCents: null,
        reason: r.ambiguous ? '付款参考命中多张订单,无法唯一确定' : '未找到匹配订单',
        groupLineIds: [], candidates: findCandidates(line, input.orders, input.channel),
      });
      continue;
    }

    const order = r.order;
    const group = groups.get(order.id)!;
    const groupLineIds = group.filter((g) => g !== r).map((g) => g.line.id);

    if (input.claimedOrderIds.has(order.id)) {
      results.push({
        lineId: line.id, outcome: 'DOUBLE_CLAIM', matchedOrderId: order.id, orderStatus: order.status, diffUsdCents: null,
        reason: '该订单已被更早批次的行认领', groupLineIds, candidates: null,
      });
      continue;
    }

    if ((SUSPENSE_ORDER_STATUSES as readonly string[]).includes(order.status)) {
      results.push({
        lineId: line.id, outcome: 'SUSPENSE', matchedOrderId: order.id, orderStatus: order.status, diffUsdCents: null,
        reason: `订单状态为「${order.status}」`, groupLineIds, candidates: null,
      });
      continue;
    }

    if ((AWAITING_CREDIT_STATUSES as readonly string[]).includes(order.status)) {
      results.push({
        lineId: line.id, outcome: 'AWAITING_CREDIT', matchedOrderId: order.id, orderStatus: order.status, diffUsdCents: null,
        reason: '订单尚未入账,提示去「确认到账」入口', groupLineIds, candidates: null,
      });
      continue;
    }

    if (order.status !== 'CREDITED') {
      // 六种状态已全部覆盖,这里只是防御性兜底(schema 演进出新状态时不静默误判)。
      results.push({
        lineId: line.id, outcome: 'SUSPENSE', matchedOrderId: order.id, orderStatus: order.status, diffUsdCents: null,
        reason: `未登记的订单状态「${order.status}」`, groupLineIds, candidates: null,
      });
      continue;
    }

    // CREDITED:多行合计后比金额(§3.8「多对一」)。
    const sum = sumGroupAmount(group.map((g) => ({ amount: g.line.amount, currency: g.line.currency })));
    if (!sum.ok) {
      results.push({
        lineId: line.id, outcome: 'AMOUNT_MISMATCH', matchedOrderId: order.id, orderStatus: order.status, diffUsdCents: null,
        reason: sum.reason, groupLineIds, candidates: null,
      });
      continue;
    }
    if (sum.currency !== order.requestedCurrency) {
      results.push({
        lineId: line.id, outcome: 'AMOUNT_MISMATCH', matchedOrderId: order.id, orderStatus: order.status, diffUsdCents: null,
        reason: `币种不符(流水 ${sum.currency},订单 ${order.requestedCurrency})`, groupLineIds, candidates: null,
      });
      continue;
    }
    const orderForCredit: FiatOrderForCredit = {
      channel: order.channel, requestedAmount: order.requestedAmount, requestedCurrency: order.requestedCurrency, metadata: order.metadata,
    };
    const calc = fiatCreditUsd(orderForCredit, { amount: sum.amount, currency: sum.currency });
    if (!calc.ok) {
      results.push({
        lineId: line.id, outcome: 'AMOUNT_MISMATCH', matchedOrderId: order.id, orderStatus: order.status, diffUsdCents: null,
        reason: calc.message, groupLineIds, candidates: null,
      });
      continue;
    }
    const diff = order.creditedUsdCents - calc.usdCents;
    if (diff === 0n) {
      results.push({
        lineId: line.id, outcome: 'MATCHED', matchedOrderId: order.id, orderStatus: order.status, diffUsdCents: 0n,
        reason: null, groupLineIds, candidates: null,
      });
    } else {
      results.push({
        lineId: line.id, outcome: 'AMOUNT_MISMATCH', matchedOrderId: order.id, orderStatus: order.status, diffUsdCents: diff,
        reason: `已入账 ${fromMinorUnits(order.creditedUsdCents, ACCOUNT_CURRENCY)} USD,流水核算 ${fromMinorUnits(calc.usdCents, ACCOUNT_CURRENCY)} USD`,
        groupLineIds, candidates: null,
      });
    }
  }

  return results;
}
