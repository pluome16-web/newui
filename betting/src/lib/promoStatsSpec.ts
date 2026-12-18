// 单条活动「数据下钻」的**口径纯层**(无 IO、无 Prisma,可直接喂真实值跑)。
//
// ── 为什么口径要抽出来(纪律 ②ˣ)────────────────────────────────────────────
// 下钻要回答的是「这个活动到底花了多少钱」,而它的每一个数都依赖两件事:
// **窗口怎么切**、**比率怎么算**。这两样埋在 SQL 里就只能靠跑一次真实聚合来验,
// 而聚合的结果又取决于库里恰好有什么数据 —— 典型的「绿得没有理由」。
//
// ── 时区口径:一律租户 tz,绝不「此刻往回 N×24 小时」────────────────────────
// 窗口下界必须锚在**租户时区的自然日边界**上。写成「此刻往回 7 天」的话,同一条
// 发放会在上午和下午落进不同的窗口,运营刷新两次看到两个数字,而两次都"对"。
// (亏损返现的周期键 2026-07-23 正是这么炸的 —— 那次是资损,这里只是报表,
//  但判据是同一条:**同一份输入在一小时后跑,窗口会变吗?**)
// 手法与 `promoLimitPeriods.weekStartUtc` 同构:平移到租户墙钟 → 取边界 → 平移回 UTC。

/** 可切的窗口档。**全期(null)是默认** —— 运营点开一条活动,先想知道的是总账。 */
export const STATS_WINDOWS = [7, 30, 90] as const;
export type StatsWindow = (typeof STATS_WINDOWS)[number];

/** 趋势图固定看近 30 天(与总览的窗口切换**互不影响**,两处各自标注口径)。 */
export const TREND_DAYS = 30;

/**
 * 窗口天数夹取。`null` = 全期。
 *
 * **非法值一律落回全期,不落回某个默认天数** —— 全期是所有窗口的超集,
 * 夹错的后果只是「看到的比想看的多」;落回 30 天则会**少显示**存量发放,
 * 而少显示是没有信号的(运营不会知道自己看的是被截断的数)。
 */
export function clampStatsDays(raw: unknown): StatsWindow | null {
  const n = typeof raw === 'string' ? Number(raw) : raw;
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  return (STATS_WINDOWS as readonly number[]).includes(n) ? (n as StatsWindow) : null;
}

/** 租户墙钟(用 `getUTC*` 读出来就是租户本地的年/月/日)。 */
function wallClock(at: Date, offsetMin: number): Date {
  return new Date(at.getTime() + offsetMin * 60_000);
}

/** 租户本地某一天 00:00 对应的真实 UTC 瞬时。 */
function localDayStartUtc(dayKey: string, offsetMin: number): Date {
  return new Date(Date.parse(`${dayKey}T00:00:00Z`) - offsetMin * 60_000);
}

/** 租户本地日键 `YYYY-MM-DD`。 */
export function statsDayKey(at: Date, offsetMin: number): string {
  return wallClock(at, offsetMin).toISOString().slice(0, 10);
}

/**
 * 往前数 `n` 天的日键(`n=0` 即当天)。**按日键算,不按毫秒减** ——
 * 减毫秒会在夏令时切换日少/多算一小时,进而把边界那天整天算漏。
 */
export function shiftDayKey(dayKey: string, n: number): string {
  return new Date(Date.parse(`${dayKey}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/**
 * 窗口下界(UTC 瞬时,含)。全期 → `null`(查询不加时间条件)。
 *
 * 「近 N 天」**含今天**:N=7 → 从今天往前数第 6 天的 00:00(租户本地)起。
 * 与报表 `sinceOf` 的既有约定一致 —— 两处对不上的话,同一条活动在下钻和报表里
 * 会显示两个数,而运营只会认为其中一个是 bug。
 */
export function statsWindowStart(now: Date, days: StatsWindow | null, offsetMin: number): Date | null {
  if (days === null) return null;
  return localDayStartUtc(shiftDayKey(statsDayKey(now, offsetMin), -(days - 1)), offsetMin);
}

/** 趋势窗口的 [起始日键, 结束日键](都含),结束日键 = 租户本地的今天。 */
export function trendRange(now: Date, offsetMin: number, days = TREND_DAYS): { fromKey: string; toKey: string } {
  const toKey = statsDayKey(now, offsetMin);
  return { fromKey: shiftDayKey(toKey, -(days - 1)), toKey };
}

/** 趋势查询的时间下界(UTC),与 `trendRange` 同源 —— 各算一遍必然漂。 */
export function trendStartUtc(now: Date, offsetMin: number, days = TREND_DAYS): Date {
  return localDayStartUtc(trendRange(now, offsetMin, days).fromKey, offsetMin);
}

/**
 * 日键序列(含两端),用于**零填充**。
 *
 * 不填零的话,没有发放的那天会在折线图上直接消失 —— 相邻两天被连成一段斜线,
 * 看起来像"一直在缓慢发放",而真相是那天一分没发。
 *
 * `from > to` 返回空;上限 400 天是防御性的(调用方只会传 30),
 * 免得日键算错时把内存吃光。
 */
export function dayKeySeries(fromKey: string, toKey: string): string[] {
  const out: string[] = [];
  let cur = fromKey;
  for (let i = 0; i < 400 && cur <= toKey; i++) {
    out.push(cur);
    cur = shiftDayKey(cur, 1);
  }
  return out;
}

/**
 * 成本率(基点)= 实际成本 / 名义发放。分母为 0 → 0。
 *
 * **与报表「活动 ROI」共用这一个实现**(报表侧原来是内联算的,本批改成调这里)——
 * 各算一遍的形态是同一条活动在两个页面显示两个成本率,而两处单看都对。
 */
export function costRateBps(grantedCents: bigint, convertedCents: bigint): number {
  if (grantedCents <= 0n) return 0;
  return Math.round((Number(convertedCents) / Number(grantedCents)) * 10000);
}

/** 完成率(基点)= 打码完成笔数 / 总发放笔数。分母为 0 → 0。 */
export function completionBps(completed: number, grants: number): number {
  if (grants <= 0) return 0;
  return Math.round((completed / grants) * 10000);
}
