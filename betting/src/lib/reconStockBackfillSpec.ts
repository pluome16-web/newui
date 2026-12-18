import { cnyToCents, recordedArrival, type SgpayArrival } from './sgpaySpec';
import { fiatCreditUsd, type FiatOrderForCredit } from './manualDepositSpec';

/**
 * T36「三类存量差错进差错台」· 判定纯层(战役「对账优化」)。无 IO、不带 `server-only` ——
 * 与全仓其余差错台纯层同一分工:服务层 `reconStockBackfill.ts` 只查数据、把结论落库,
 * 这里只吃数据形状、吐建单计划。
 *
 * PRD `docs/prd/2026-09-22-reconciliation-system.md` §-1a;台账 D-481(指挥官代定口径)。
 *
 * 本文件装两件事:
 * ① 三个 dedupeKey 前缀(**写死,T10 收敛 SGPay 一类时必须沿用**,任务卡第 1 节③)+ 拼接函数;
 * ② SGPay 一张 MISMATCH 单该建哪几类差错单的判定(`sgpayBackfillPlan`)—— 0/1/2 张,
 *    各自的差额(CNY 分 + 折美元分,复用仓库已有的按锁定牌价换算函数 `fiatCreditUsd`,
 *    不新写一份换算)。
 *
 * 流水行(D08 挂账)与归集(D03)两类的候选条件本身要查库(反查 `DepositOrder.settlementLineId` /
 * 有没有已挂着的 D03 单),不是纯判断,留在服务层;归集类干脆直接复用 T35 现成的
 * `sweepVerify.findOrBuildSweepException`,这里不重复判一遍。
 */

// ── ① dedupeKey(写死,T10 必须沿用,见任务卡第 1 节③收敛条件)────────────────

export const SUSPENSE_DEDUPE_PREFIX = 'D08:suspense:line:';
export const SGPAY_AMOUNT_DIFF_DEDUPE_PREFIX = 'D05:amount_diff:order:';
export const SGPAY_OURS_MISSING_DEDUPE_PREFIX = 'D05:ours_missing:order:';

export function suspenseDedupeKey(settlementLineId: string): string {
  return `${SUSPENSE_DEDUPE_PREFIX}${settlementLineId}`;
}
export function sgpayAmountDiffDedupeKey(orderId: string): string {
  return `${SGPAY_AMOUNT_DIFF_DEDUPE_PREFIX}${orderId}`;
}
export function sgpayOursMissingDedupeKey(orderId: string): string {
  return `${SGPAY_OURS_MISSING_DEDUPE_PREFIX}${orderId}`;
}

// ── ② SGPay 存量补建计划 ──────────────────────────────────────────────────────

export interface SgpayBackfillOrder {
  id: string;
  requestedAmount: string;
  requestedCurrency: string;
  /** SGPay 单一定是这个值,调用方（服务层）已按 `channel='sgpay'` 筛过候选;这里仍显式收,
   *  好让 `fiatCreditUsd` 走它的 sgpay 分支(锁定牌价,不回退静态汇率)。 */
  channel: string;
  metadata: unknown;
}

export interface SgpayBackfillItem {
  kind: 'amount_diff' | 'ours_missing';
  dedupeKey: string;
  /** CNY 分,BigInt;正数 = 玩家多付(D-481 任务卡第 1 节②明文口径)。判不了留空。 */
  diffMinor: bigint | null;
  /** 折美元分,复用 `fiatCreditUsd`(与人工入账上限判定、结算导入同一份换算)。换算失败留空。 */
  diffUsdCents: bigint | null;
  diffUnit: string | null;
  /** 判不了 / 无法解析时的说明,写进 `theirsSnapshot._note` 给运营看。 */
  note: string | null;
}

/** 两个 CNY 金额字符串是不是同一笔钱(私有 `sgpaySpec.sameAmount` 未导出,基于已导出的
 *  `cnyToCents` 原样复刻同一等值判据,不是另写一份换算)。 */
function sameCnyAmount(a: string, b: string): boolean {
  try {
    return cnyToCents(a) === cnyToCents(b);
  } catch {
    return a.trim() === b.trim();
  }
}

/** `cnyToCents(after) − cnyToCents(before)`,任一边解析失败就判不了(返回 null,不抛)。 */
function safeDiffMinor(afterCny: string, beforeCny: string): bigint | null {
  try {
    return cnyToCents(afterCny) - cnyToCents(beforeCny);
  } catch {
    return null;
  }
}

/** 按锁定牌价把 `after`/`before` 两个 CNY 金额分别折成美元分再相减;任一边换算失败就留空
 *  (不新写一份换算,直接复用 `fiatCreditUsd` 两次)。 */
function safeDiffUsdCents(order: FiatOrderForCredit, afterCny: string, beforeCny: string): bigint | null {
  const after = fiatCreditUsd(order, { amount: afterCny });
  const before = fiatCreditUsd(order, { amount: beforeCny });
  if (!after.ok || !before.ok) return null;
  return after.usdCents - before.usdCents;
}

/** `sgpayDuplicates` 最近一条 `diff` 文案里的「实付金额 A → B」,提取不出来就是 null
 *  (`fiatAlerts.noteDuplicateSgpayArrival` 写入的原文,来自 `sgpaySpec.arrivalDiff`)。 */
const DUPLICATE_AMOUNT_DIFF_RE = /实付金额 (\S+) → (\S+)/;
export function parseDuplicateAmountDiff(diffText: string): { before: string; after: string } | null {
  const m = DUPLICATE_AMOUNT_DIFF_RE.exec(diffText);
  return m ? { before: m[1], after: m[2] } : null;
}

function latestDuplicateDiffText(duplicates: readonly unknown[]): string | null {
  const last = duplicates[duplicates.length - 1];
  if (!last || typeof last !== 'object') return null;
  const diff = (last as Record<string, unknown>).diff;
  return typeof diff === 'string' ? diff : null;
}

/**
 * 一张 SGPay MISMATCH 单该建哪几类差错单(D-481 任务卡第 1 节②,0–2 张):
 * · 只有金额不符(实付 ≠ 下单)→ 1 张 `amount_diff`;
 * · 只有二次到账(`sgpayDuplicates` 非空)→ 1 张 `ours_missing`;
 * · 两者都有 → 2 张;
 * · 既无到账证据(`recordedArrival` 返回 null)也无二次到账痕迹 → 仍建 1 张 `amount_diff`,
 *   差额留空、`note` 写明「判不了」(不许因为判不了就不建);
 * · 实付 = 下单且无二次到账(防御格,不该被标 MISMATCH)→ 0 张。
 */
export function sgpayBackfillPlan(order: SgpayBackfillOrder): SgpayBackfillItem[] {
  const meta = (order.metadata && typeof order.metadata === 'object' && !Array.isArray(order.metadata))
    ? order.metadata as Record<string, unknown> : {};
  const arrival: SgpayArrival | null = recordedArrival(meta);
  const duplicates = Array.isArray(meta.sgpayDuplicates) ? meta.sgpayDuplicates : [];
  const creditOrder: FiatOrderForCredit = {
    channel: order.channel, requestedAmount: order.requestedAmount, requestedCurrency: order.requestedCurrency, metadata: order.metadata,
  };
  const items: SgpayBackfillItem[] = [];

  if (!arrival || !arrival.receivedAmount) {
    items.push({
      kind: 'amount_diff', dedupeKey: sgpayAmountDiffDedupeKey(order.id),
      diffMinor: null, diffUsdCents: null, diffUnit: null,
      note: '判不了:这张单没有留下任何到账证据(sgpayCredit 缺失或无实付金额),差额无法判定',
    });
  } else if (!sameCnyAmount(arrival.receivedAmount, order.requestedAmount)) {
    const diffMinor = safeDiffMinor(arrival.receivedAmount, order.requestedAmount);
    const diffUsdCents = diffMinor === null ? null : safeDiffUsdCents(creditOrder, arrival.receivedAmount, order.requestedAmount);
    items.push({
      kind: 'amount_diff', dedupeKey: sgpayAmountDiffDedupeKey(order.id),
      diffMinor, diffUsdCents, diffUnit: diffMinor !== null ? 'CNY' : null,
      note: diffMinor === null ? '判不了:实付或下单金额格式不合法,差额无法折算' : null,
    });
  }

  if (duplicates.length > 0) {
    const diffText = latestDuplicateDiffText(duplicates);
    const parsed = diffText ? parseDuplicateAmountDiff(diffText) : null;
    const diffMinor = parsed ? safeDiffMinor(parsed.after, parsed.before) : null;
    const diffUsdCents = parsed && diffMinor !== null ? safeDiffUsdCents(creditOrder, parsed.after, parsed.before) : null;
    items.push({
      kind: 'ours_missing', dedupeKey: sgpayOursMissingDedupeKey(order.id),
      diffMinor, diffUsdCents, diffUnit: diffMinor !== null ? 'CNY' : null,
      note: parsed ? null : '判不了:二次到账记录里没有可解析的实付金额差异(可能只是通道单号不同)',
    });
  }

  return items;
}
