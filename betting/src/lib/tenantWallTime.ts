// 后台**时间输入**按租户时区解释的换算(T08,2026-09-13)。纯函数、无 IO、无 `server-only`,
// 单测在 `test/lotteryAdminTzInput.test.ts`。
//
// 为什么需要:antd 的 DatePicker 产出的是**浏览器本地时区**的 dayjs,原来的写法 `d.toISOString()`
// 把运营点的那一格按**他电脑所在的时区**解释成时刻。后台显示却按租户时区(`useAdminTime`)——
// 运营在 UTC+9 的电脑上给 UTC+8 的租户填「20:30 截止」,落库是 19:30,列表也显示 19:30,
// 而他以为自己填的是 20:30(纽约的电脑上差 12 小时,连自动带出的开奖日期都错一天)。
//
// 做法:只取运营点的**墙钟数字**(年月日时分秒),把它当成租户墙钟换成 UTC 时刻。
// 两个方向都只用 `Date.UTC` / `getUTC*`,**不碰本地时区** —— 结果与浏览器时区、夏令时都无关。
//
// 与 `siteTime.ts` 的关系:那一层只做「时刻 → 显示串」的翻译,刻意不提供反解;
// 这里给的是**输入**方向,吃的是运营点选的数字(不是显示串),所以放在单独的文件里。

/** 一个墙钟时刻的各位。`month` 是 1~12(不是 JS 的 0 基)。 */
export interface WallParts { year: number; month: number; day: number; hour: number; minute: number; second: number }

/** 把「租户墙钟」换成 UTC 时刻。`tzOffsetMin` 与 `useAdminTime().tzOffsetMin` 同一口径(东正西负,分钟)。 */
export function wallToInstant(p: WallParts, tzOffsetMin: number): Date {
  return new Date(Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - tzOffsetMin * 60_000);
}

/**
 * 「不能选未来」在选择器上的判定(T26,2026-09-13,提现「链下付款」的付款时间)。
 *
 * 日与时刻一律按**租户墙钟**和「此刻」(`nowMs`,UTC 毫秒)比,不碰浏览器本地时区 ——
 * 原来那句 `d.valueOf() > Date.now()` 拿的是浏览器本地时区的 dayjs,换一台时区不同的电脑,
 * 「今天」「明天」的边界就跟着挪。
 *
 * - `dayDisabled`:这一天整天都晚于此刻(租户墙钟上晚于今天);
 * - `hours` / `minutes(h)` / `seconds(h, m)`:这一天里晚于此刻的那几格 —— 早于今天的日子一格不禁,
 *   晚于今天的日子全禁,今天只禁此刻之后的。
 */
export function futureWallLimits(p: Pick<WallParts, 'year' | 'month' | 'day'>, tzOffsetMin: number, nowMs: number) {
  const now = instantToWall(new Date(nowMs), tzOffsetMin)!;
  const dayKey = (x: Pick<WallParts, 'year' | 'month' | 'day'>) => x.year * 10_000 + x.month * 100 + x.day;
  const cmp = Math.sign(dayKey(p) - dayKey(now));
  const range = (from: number, to: number) => (from > to ? [] : Array.from({ length: to - from + 1 }, (_, i) => from + i));
  return {
    dayDisabled: cmp > 0,
    hours: (): number[] => (cmp < 0 ? [] : cmp > 0 ? range(0, 23) : range(now.hour + 1, 23)),
    minutes: (h: number): number[] => {
      if (cmp < 0 || (cmp === 0 && h < now.hour)) return [];
      return cmp > 0 || h > now.hour ? range(0, 59) : range(now.minute + 1, 59);
    },
    seconds: (h: number, m: number): number[] => {
      if (cmp < 0 || (cmp === 0 && (h < now.hour || (h === now.hour && m < now.minute)))) return [];
      return cmp > 0 || h > now.hour || m > now.minute ? range(0, 59) : range(now.second + 1, 59);
    },
  };
}

/** UTC 时刻 → 它在租户时区的墙钟各位。取不出有效时刻时返回 null(不返回一个假日期)。 */
export function instantToWall(at: Date | string, tzOffsetMin: number): WallParts | null {
  const d = typeof at === 'string' ? new Date(at) : at;
  if (Number.isNaN(d.getTime())) return null;
  const w = new Date(d.getTime() + tzOffsetMin * 60_000);
  return {
    year: w.getUTCFullYear(), month: w.getUTCMonth() + 1, day: w.getUTCDate(),
    hour: w.getUTCHours(), minute: w.getUTCMinutes(), second: w.getUTCSeconds(),
  };
}
