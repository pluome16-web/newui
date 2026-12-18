import { sumOurs, addOursTotals, type OursTotals } from './fiatBalanceSpec';
import { addDays, resolveFiatRunsRange, type FiatRunsRange } from './fiatReconRunsViewSpec';

/**
 * **法币通道日汇总(D07「每日」那一半)· 聚合纯层**(T11c,战役「对账优化」,台账 D-540 / D-557 / D-560)。
 * 无 IO、不带 `server-only`:取数层 `fiatDailySummary.ts`、接口、页面与单测读同一份。
 *
 * PRD `docs/prd/2026-09-22-reconciliation-system.md` §3.7「通道 × 日:笔数 / 人民币 / 美元 / 手续费 / 金额不符笔数」。
 * D07 是**展示与信号**,不是判定维度:「实时」那一半(入账当场标金额不符并建差错单)在 `fiatMismatch.ts`;
 * 这里只把「每个通道每天进了多少」摆出来,**不下一致 / 不符的结论,也不写 `ReconRun`**(D-560 第 1 条)。
 *
 * ── 判定层不认识任何具体通道(PRD §2.7 实施约束 1)───────────────────────────────
 * 本文件在 `test/fiatReconSpecChannelNeutral.test.ts` 的扫描面里:不许出现任何具体通道的名字与它专有的
 * metadata 键。实付 / 手续费由通道适配器 `ourFact()` 翻好交进来,日切由适配器给(取数层用 `fiatWindowBounds`)。
 *
 * ── 口径(D-560,指挥官代定,PO 可推翻)─────────────────────────────────────────────
 * · **一行 = 通道 × 通道日**;一张单归哪一天看 `creditedAt`(入账那一刻)落在哪个通道日。
 * · **冲正单按入账日算进当天,另列「其中已冲正」**(PO 定 A,D-557;与 D06 余额粗核同一口径:钱在付款那一刻
 *   进了通道,事后冲正不改变那一天进过这笔钱)。所以「入账笔数 / 实付合计 / 入账美元」**含**事后被冲正的单,
 *   「其中已冲正」是它们里面的一部分,不是另外加的。实付 / 手续费照 D06 的做法**按「已入账」翻译**
 *   (作废 / 冲正单若按当前状态翻,实付与手续费会是 `null`,冲正单就从当天的实付里消失了)。
 * · **实付未知 / 手续费未知单列计数,不当 0**:运营「确认到账」那条路不带通道回执,手续费没有来源 → 未知;
 *   合计只加**已知**的那部分,未知的笔数另给一格,页面上看得见「这天的手续费合计少算了几笔」。
 *   实付合计与手续费合计**各自**按「自己那一项已知」计入(一张单实付已知、手续费未知 → 实付进合计、手续费不进);
 *   这与 D06 的「净额只算两项都已知的单」不同,D06 那一份(`netMinor` / `paidMinor` / `feeMinor`)原样不动。
 * · **金额不符** = 当天入账的单里 `reconStatus = MISMATCH` 的笔数(唯一写入口 `fiatMismatch.mismatchColumns`)。
 *
 * ── 一份口径 ─────────────────────────────────────────────────────────────────────
 * 逐单求和只有 `fiatBalanceSpec.sumOurs` 一份(D06 用的同一个函数,T11c 给它加了「各自已知」两个合计,
 * 原有字段不变);跨批合并用同文件的 `addOursTotals`。本文件只做「哪几张单进哪一格」的分拣。
 */

/** 一次最多查多少个通道日(含两端)。 */
export const FIAT_DAILY_MAX_SPAN_DAYS = 31;
/** 不给日期时默认最近多少个通道日(含今天)。 */
export const FIAT_DAILY_DEFAULT_SPAN_DAYS = 14;
/** 每格(金额不符 / 已冲正)随行带回的订单号上限:页面点开看这一天是哪几张;超了只给前这么多张并标「还有」。 */
export const FIAT_DAILY_ORDER_ID_CAP = 50;

/**
 * 起止通道日。校验(格式 / 不存在的日子 / 开始晚于结束 / 只给一头)与逐笔复核等三个页签是**同一个函数**
 * (`resolveFiatRunsRange`),只换跨度上限与默认天数 —— 不另写一份日期校验。
 */
export function resolveFiatDailyRange(input: { from?: string | null; to?: string | null }, today: string): FiatRunsRange {
  return resolveFiatRunsRange(input, today, { maxSpanDays: FIAT_DAILY_MAX_SPAN_DAYS, defaultSpanDays: FIAT_DAILY_DEFAULT_SPAN_DAYS });
}

/** `from`..`to` 的每个通道日,**降序**(最新一天在最上面,与其余页签同一顺序)。调用方先经 {@link resolveFiatDailyRange}。 */
export function fiatDailyDays(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = to; d >= from; d = addDays(d, -1)) out.push(d);
  return out;
}

/** 取数层交进来的「一张当天入账的单」:实付 / 手续费已由适配器按「已入账」翻好(取不到 = `null`)。 */
export interface FiatDailyItem {
  orderId: string;
  paidMinor: bigint | null;
  feeMinor: bigint | null;
  /** 入账时折成的美元(分)。冲正不清零这一列,所以冲正单照样有值。 */
  creditedUsdCents: bigint;
  /** `reconStatus = MISMATCH`。 */
  mismatch: boolean;
  /** 事后被冲正(`status = REVERSED`)。 */
  reversed: boolean;
}

/** 一天(或一天里的一批单)的累计。 */
export interface FiatDailyAcc {
  all: OursTotals;
  reversed: OursTotals;
  creditedUsdCents: bigint;
  mismatchCount: number;
  /** 前 {@link FIAT_DAILY_ORDER_ID_CAP} 张(按取数顺序)。 */
  mismatchOrderIds: string[];
  reversedOrderIds: string[];
}

export function emptyFiatDailyAcc(): FiatDailyAcc {
  return { all: sumOurs([]), reversed: sumOurs([]), creditedUsdCents: 0n, mismatchCount: 0, mismatchOrderIds: [], reversedOrderIds: [] };
}

/** 一批单 → 这批的累计。逐单求和交给 `sumOurs`(D06 同一个函数),这里只分拣。 */
export function summarizeFiatDailyBatch(items: readonly FiatDailyItem[]): FiatDailyAcc {
  const reversedItems = items.filter((it) => it.reversed);
  const mismatchItems = items.filter((it) => it.mismatch);
  let usd = 0n;
  for (const it of items) usd += it.creditedUsdCents;
  return {
    all: sumOurs(items),
    reversed: sumOurs(reversedItems),
    creditedUsdCents: usd,
    mismatchCount: mismatchItems.length,
    mismatchOrderIds: mismatchItems.slice(0, FIAT_DAILY_ORDER_ID_CAP).map((it) => it.orderId),
    reversedOrderIds: reversedItems.slice(0, FIAT_DAILY_ORDER_ID_CAP).map((it) => it.orderId),
  };
}

/** 两批合并(取数层按游标分批取,逐批累加;分几批取,结果都一样 —— 单测钉着)。 */
export function mergeFiatDailyAcc(a: FiatDailyAcc, b: FiatDailyAcc): FiatDailyAcc {
  return {
    all: addOursTotals(a.all, b.all),
    reversed: addOursTotals(a.reversed, b.reversed),
    creditedUsdCents: a.creditedUsdCents + b.creditedUsdCents,
    mismatchCount: a.mismatchCount + b.mismatchCount,
    mismatchOrderIds: [...a.mismatchOrderIds, ...b.mismatchOrderIds].slice(0, FIAT_DAILY_ORDER_ID_CAP),
    reversedOrderIds: [...a.reversedOrderIds, ...b.reversedOrderIds].slice(0, FIAT_DAILY_ORDER_ID_CAP),
  };
}

/** 页面上的一行。金额一律 BigInt 最小单位(实付 / 手续费是通道币种的分,美元是美分)。 */
export interface FiatDailyRow {
  /** 通道日 `YYYY-MM-DD`。 */
  day: string;
  /** 当天入账的单数(含事后被冲正的)。 */
  count: number;
  /** Σ实付,只加实付已知的单。 */
  paidMinor: bigint;
  /** Σ入账美元(美分)。 */
  creditedUsdCents: bigint;
  /** Σ手续费,只加手续费已知的单。 */
  feeMinor: bigint;
  paidUnknownCount: number;
  feeUnknownCount: number;
  mismatchCount: number;
  /** 其中已冲正:笔数 · Σ实付(实付已知的)· 实付未知的笔数。 */
  reversedCount: number;
  reversedPaidMinor: bigint;
  reversedPaidUnknownCount: number;
  mismatchOrderIds: string[];
  mismatchOrderIdsTruncated: boolean;
  reversedOrderIds: string[];
  reversedOrderIdsTruncated: boolean;
}

export function fiatDailyRowOf(day: string, acc: FiatDailyAcc): FiatDailyRow {
  return {
    day,
    count: acc.all.count,
    paidMinor: acc.all.paidKnownMinor,
    creditedUsdCents: acc.creditedUsdCents,
    feeMinor: acc.all.feeKnownMinor,
    paidUnknownCount: acc.all.paidUnknownCount,
    feeUnknownCount: acc.all.feeUnknownCount,
    mismatchCount: acc.mismatchCount,
    reversedCount: acc.reversed.count,
    reversedPaidMinor: acc.reversed.paidKnownMinor,
    reversedPaidUnknownCount: acc.reversed.paidUnknownCount,
    mismatchOrderIds: acc.mismatchOrderIds,
    mismatchOrderIdsTruncated: acc.mismatchCount > acc.mismatchOrderIds.length,
    reversedOrderIds: acc.reversedOrderIds,
    reversedOrderIdsTruncated: acc.reversed.count > acc.reversedOrderIds.length,
  };
}
