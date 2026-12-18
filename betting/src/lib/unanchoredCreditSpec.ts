// 无锚入账阈值的**判定层**(纯函数、无 IO、无 `server-only`)。
//
// PRD `docs/prd/2026-09-05-elitehubz-production-readiness.md` §3.2。
//
// ── 「无锚入账」是什么 ──────────────────────────────────────────────────────
// 对方可以在**没有任何前置下注**的情况下直接给玩家加钱:`/wallet` Type 16 Credit ·
// `/promowin` 正数 · `/refund` Type 8 Adjust 正数。这三条路上没有「注」可以对照,
// 也就没有任何东西能证明这笔钱该发 —— 对方系统出错或被人操纵时,它是**最短的一条提款路**。
//
// ── 为什么超阈了还照常入账 ──────────────────────────────────────────────────
// 拒收等于告诉对方「这笔没发成」,而对方那边已经记了账 —— 两边金额从此永久分叉。
// 所以口径是**照常入账 + 挂玩家资金保护态 + 风控标记 + 告警**(PRD P-2):
// 钱进来了但提不走,人工看过再放行。判定「进不进保护态」在 `fundsHoldSpec.ts`,
// 本层只回答「超没超」。
//
// 金额一律 BigInt 分,禁浮点。

/** 平台默认单笔上限($500)。与 `PROVIDER_FIELDS.elitehubz.unanchoredMaxPerTx` 的默认值同源。 */
export const DEFAULT_UNANCHORED_MAX_PER_TX_CENTS = 50_000n;
/** 平台默认单日累计上限($2,000)。 */
export const DEFAULT_UNANCHORED_MAX_PER_DAY_CENTS = 200_000n;

export interface UnanchoredAlertTextInput {
  provider: string;
  /** 运营拿它一搜就到的那个号(`playerNo` 优先,回落用户名/内部 id)。 */
  who: string;
  amountCents: bigint;
  /** 超了哪一条(「超单笔上限」「超单日累计上限」,可用 + 连起来)。 */
  why: string;
  /** 归属日(GMT+0)。 */
  day: string;
  /** 当日累计,**含本笔**。 */
  dayTotalCents: bigint;
  reason: string | null | undefined;
  txRef: string;
}

/**
 * 无锚入账超阈告警的标题与正文。**说得出是哪个玩家、多少钱、为什么冻** ——
 * 只说「无锚入账超阈」的话,运营收到之后第一件事仍然是回来翻库。
 * 抽成纯函数是为了能喂输入真跑、断言产出(T28:告警与服务状况页不解析 markdown)。
 */
export function unanchoredCreditAlertText(i: UnanchoredAlertTextInput): { title: string; detail: string } {
  const usd = (c: bigint) => `$${(Number(c) / 100).toFixed(2)}`;
  return {
    title: `玩家 ${i.who} 收到超额的无锚入账,已冻结提现待人工放行`,
    detail:
      `供应商 ${i.provider} 在没有前置下注的情况下给玩家 ${i.who} 入账 ${usd(i.amountCents)}(${i.why});`
      + `该玩家 ${i.day}(GMT+0)的无锚入账累计已达 ${usd(i.dayTotalCents)}。`
      + `钱已照常入账(拒收会让两边账目永久对不上),但该玩家已进入资金保护态:提现与下注被拒。`
      + `请核实对方为什么发这笔钱,确认无误后在后台用户详情解除资金保护。`
      + `对方给的理由:${i.reason ?? '(未提供)'};我方流水号 ${i.txRef}`,
  };
}

export interface UnanchoredCreditInput {
  /** 本笔入账金额,**正数**,分。 */
  amountCents: bigint;
  /**
   * 该玩家**当日已无锚入账合计**,分(不含本笔)。
   * 日界按对方 `TransactionDate` 的 GMT+0 自然日算(PRD P-11)—— **在调用方算**,
   * 本层不碰时钟:纯函数取 `Date.now()` 会让「同一份输入明天跑结果不同」。
   */
  todayCreditedCents: bigint;
  /** 已取值的单笔上限(见 `effectiveProviderLimits`)。**0 = 不限**。 */
  maxPerTxCents: bigint;
  /** 已取值的单日上限。**0 = 不限**。 */
  maxPerDayCents: bigint;
}

export interface UnanchoredCreditVerdict {
  overPerTx: boolean;
  overPerDay: boolean;
  /** 任一超阈 = 该挂资金保护态(原因 `unanchored_credit`)。 */
  shouldHold: boolean;
}

/**
 * 超没超阈。**三态口径照抄 `gameLimits.overBetLimit`**:
 * 上限 0 = 租户/平台显式选择「不限」;未配 = 平台默认(那一步在 `effectiveProviderLimits`,不在这里)。
 * 各写一遍的形态是「同一个 0 在两个闸上含义相反」。
 *
 * **只判入账侧**:Debit / PromoWin 负数不过这道闸(它们是扣款,走普通防穿透,余额不足回 301)。
 * 传进来的 `amountCents` 若非正数,一律判不超 —— 本层不替调用方决定「负数算不算」,
 * 但也绝不把一笔扣款说成超阈。
 */
export function evaluateUnanchoredCredit(input: UnanchoredCreditInput): UnanchoredCreditVerdict {
  const amount = input.amountCents;
  if (amount <= 0n) return { overPerTx: false, overPerDay: false, shouldHold: false };

  const overPerTx = input.maxPerTxCents !== 0n && amount > input.maxPerTxCents;
  // 日累计**含本笔**:不含的话最后一笔永远压线不过,阈值实际被抬高了一整笔。
  const overPerDay = input.maxPerDayCents !== 0n && input.todayCreditedCents + amount > input.maxPerDayCents;
  return { overPerTx, overPerDay, shouldHold: overPerTx || overPerDay };
}
