// 无锚入账的**归日层**(纯函数、无 IO、无 `server-only`)。
//
// PRD `docs/prd/2026-09-05-elitehubz-production-readiness.md` §3.2(P-11)。
// 「超没超阈」在 `unanchoredCreditSpec.ts`,本层只回答两件事:
//   ① 这一笔算**哪一天**的(对方 `TransactionDate` 的 GMT+0 自然日);
//   ② 要把「那一天已经入了多少」查出来,**落库时刻要扫多宽的窗**。
//
// ── 为什么日界不能自己算 ────────────────────────────────────────────────────
// 拉单(`elitehubzOrders`)、逐笔勾对(`elitehubzReconcile`)、本层三处必须同一把尺子
// (`ehDateKeyUtc`,GMT+0)。各算各的差 8 小时,而那种错**金额侧完全正常、只有归属错**,
// 一句报错都没有 —— 表现是「日累计 2000 的闸,在每天首尾几小时形同虚设」。
//
// ── 为什么要有扫描窗这个概念 ────────────────────────────────────────────────
// 日累计要把「同一天的其它无锚入账」加起来,而 `ProviderTransaction` 上**没有**存对方
// 交易时刻的列(`roundSettleTime` 是 cryptogame 的归日基准,不能借用;`prisma/` 本单不碰)。
// 对方那个时刻存进了凭证 `metadata`,所以只能:**按落库时刻取一批候选行 → 按凭证里存的
// 日键筛**。窗口取多宽不是拍脑袋:见 `unanchoredScanWindow` 的不变量。

import { ehDateKeyUtc, ehDayStartUtc } from '@/integrations/elitehubz/spec';

/**
 * 对方交易时刻与我方落库时刻允许差多远(**7 天**)。
 *
 * 它同时是两件事的口径,**必须是同一个数**:
 *  · 超过它的 `TransactionDate` 判为不可信 → 回落我方此刻(见 `resolveProviderTxDate`);
 *  · 扫描窗按它加宽(见 `unanchoredScanWindow`)。
 * 各写一个数的话,窗口会漏掉本该算进来的行,而漏掉的表现是**日累计偏小 → 闸偏松**,
 * 且没有任何信号。
 */
export const UNANCHORED_MAX_TX_DATE_SKEW_MS = 7 * 86_400_000;

const DAY_MS = 86_400_000;

export type TxDateFallback = null | 'unparseable' | 'out_of_range';

export interface ResolvedTxDate {
  /** 用来归日的时刻(毫秒)。 */
  atMs: number;
  /** GMT+0 自然日键 `yyyy-MM-dd`。 */
  day: string;
  /**
   * 非 null = 没能用对方那个值,回落了我方此刻,**并说得出为什么**。
   * 静默回落是最坏形态:日累计会挪到错的一天,而两边金额都对得上。
   */
  fallback: TxDateFallback;
}

/**
 * 对方 `TransactionDate` → 归日用的时刻。
 *
 * **认不出来一律回落我方此刻,绝不拒收**(PRD §3.2 的总口径:拒收等于把对方已经发出的
 * 钱变没,两边账目永久分叉)。日期格式对方文档只写了 `string`、没给样例(清单未答),
 * 所以这里对格式保持宽容,只对**结果**严格:
 *
 * 1. 解析不出时刻 → `unparseable`;
 * 2. 解析出来但与我方此刻差得离谱(> `UNANCHORED_MAX_TX_DATE_SKEW_MS`)→ `out_of_range`。
 *    第 2 条不是洁癖:扫描窗的宽度就是按这个上界推出来的(见下),超出它的日期会让
 *    「那一天已经入了多少」永远查不全 —— 与其带着一个查不全的累计去判闸,不如归到今天,
 *    今天的累计是查得全的。
 */
export function resolveProviderTxDate(
  raw: unknown, nowMs: number, maxSkewMs: number = UNANCHORED_MAX_TX_DATE_SKEW_MS,
): ResolvedTxDate {
  const s = typeof raw === 'string' ? raw.trim() : '';
  const parsed = s === '' ? NaN : Date.parse(s);
  if (!Number.isFinite(parsed)) {
    return { atMs: nowMs, day: ehDateKeyUtc(new Date(nowMs)), fallback: 'unparseable' };
  }
  if (Math.abs(parsed - nowMs) > maxSkewMs) {
    return { atMs: nowMs, day: ehDateKeyUtc(new Date(nowMs)), fallback: 'out_of_range' };
  }
  return { atMs: parsed, day: ehDateKeyUtc(new Date(parsed)), fallback: null };
}

/**
 * 查「某个 GMT+0 日已入了多少」时,**落库时刻**要扫的窗(左闭右开)。
 *
 * 不变量(这就是窗口宽度的来历,不是拍的):每一行的归日时刻与它自己的落库时刻相差
 * 不超过 `maxSkewMs`(超过的在 `resolveProviderTxDate` 里已经被回落成落库时刻,差值 0)。
 * 所以归日落在 `[D, D+1天)` 的行,落库时刻必然落在 `(D − skew, D + 1天 + skew)`。
 * 按这个区间取候选,**不可能漏掉任何一行**;多取到的邻日行由调用方按凭证里的日键筛掉。
 *
 * 反过来说:窗口窄一格就会漏,而漏的方向是**日累计偏小 → 该冻的没冻**,零信号。
 */
export function unanchoredScanWindow(
  day: string, maxSkewMs: number = UNANCHORED_MAX_TX_DATE_SKEW_MS,
): { from: Date; to: Date } {
  const start = ehDayStartUtc(day).getTime();
  return { from: new Date(start - maxSkewMs), to: new Date(start + DAY_MS + maxSkewMs) };
}

/** 凭证 `metadata` 里存归日的键名。写侧与读侧共用,拼错就是「累计恒为 0」。 */
export const UNANCHORED_DAY_META_KEY = 'unanchoredDay';

/**
 * 一条候选行算不算进这一天。
 *
 * **读不出日键的行一律算进来**(保守方向):它只会把累计做大 → 更容易触发保护态。
 * 反过来「读不出就跳过」的话,凭证 metadata 一旦变形,这道闸会静默变成永远不触发。
 */
export function creditCountsForDay(metaDay: unknown, day: string): boolean {
  return typeof metaDay === 'string' && metaDay !== '' ? metaDay === day : true;
}
