// 限领周期(`limits.perUser.period`)的**窗口下界**。纯函数、无 IO —— 单测在
// `test/promoLimitPeriods.test.ts`。**周期口径是资金正确性的承重件**(审查 #219:周期键
// 一旦算错,幂等锚全部失配、按天/按周重复发钱),所以抽出来单独钉,不藏在计数逻辑里。
//
// ── 时区口径:一律租户 tz,绝不用服务器 tz ─────────────────────────────────────
// 项目里两套日界并存:返现 `cashbackPeriods` 用**服务器进程 tz**(`setHours`),返水
// `rebate` 用**租户 tz**(offset 参数)。限领是发钱口径,必须跟租户走 —— 否则同一条
// 「每周限领 1 次」会随部署机器所在时区漂移。所以「按日」直接复用 `rebate` 的日窗口,
// 「按周」在这里新写一个与它**同构**的纯函数(先平移到租户墙钟、取边界、再平移回 UTC)。
import { rebateDateKey, rebateDayWindowUtc } from './rebate';

export type LimitPeriod = 'lifetime' | 'day' | 'week' | 'month';

/** 租户 tz 的 **ISO 周一 00:00** 对应的 UTC 瞬时。
 *
 *  做法与 `rebateDayWindowUtc` 同一手法:`now + offset` 得到租户"墙钟"时间(此时用
 *  `getUTC*` 读出的就是租户本地的年/月/日/星期);取本地 ISO 周一零点的数值,再 `- offset`
 *  平移回真实 UTC。`Date.UTC` 会自动归一化 `日 - isoIdx` 的跨月/跨年负值。
 */
export function weekStartUtc(now: Date, offsetMin: number): Date {
  const shifted = new Date(now.getTime() + offsetMin * 60_000); // 租户墙钟
  const isoIdx = (shifted.getUTCDay() + 6) % 7; // 0=Mon … 6=Sun(基于租户墙钟的星期)
  const localMondayMidnight = Date.UTC(
    shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate() - isoIdx, 0, 0, 0, 0,
  );
  return new Date(localMondayMidnight - offsetMin * 60_000); // 平移回真实 UTC
}

/**
 * 某个限领周期的窗口**下界**(UTC,含);`lifetime` 无下界返回 `null`(计数不加时间条件)。
 * 计数方只需 `createdAt >= start`:窗口上界就是"此刻",无需显式上界。
 */
export function periodStartUtc(period: LimitPeriod, now: Date, offsetMin: number): Date | null {
  if (period === 'day') {
    const [start] = rebateDayWindowUtc(rebateDateKey(now, offsetMin), offsetMin);
    return start;
  }
  if (period === 'week') return weekStartUtc(now, offsetMin);
  if (period === 'month') return monthStartUtc(now, offsetMin);
  return null; // lifetime —— 全量累计,不加下界
}

/** 租户 tz 的**当月 1 日 00:00** 对应的 UTC 瞬时(批 3,2026-09-12)。
 *
 *  与 `weekStartUtc` 同一手法,理由也相同:先平移到租户墙钟,按墙钟取本地月初,再平移回 UTC。
 *
 *  ⚠️ **必须锚在日历月初,不能写成「往回 30 天」**。往回 30 天的形态是周期键**每天前移**、
 *  窗口互相重叠 —— 本项目在亏损返现上为此付过一次 P0(#219,周返现被按天重发最多 7 次)。
 *  判据就是那次留下的那句话:**同一份输入在明天跑,这个起点会变吗?** 月初不会,往回 30 天会。
 *
 *  跨年由 `Date.UTC` 自己归一化(1 月的上一月是去年 12 月),与 `weekStartUtc` 处理跨月负值同理。 */
export function monthStartUtc(now: Date, offsetMin: number): Date {
  const shifted = new Date(now.getTime() + offsetMin * 60_000); // 租户墙钟
  const localMonthStart = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), 1, 0, 0, 0, 0);
  return new Date(localMonthStart - offsetMin * 60_000);
}
