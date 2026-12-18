// 玩家「我的数据」的时间轴。纯函数、无 IO —— 单测在 test/playerStatsPeriods.test.ts。
//
// 设计稿的三个周期是滚动 7 天、滚动 30 天和累计。前两档按日返回，累计档的
// 汇总覆盖全部历史，但图表只返回最近 12 个自然月，避免历史越长接口越大。
// 所有日/月边界都按租户结算时区计算，与返水、报表使用同一套 dateKey 口径。

/** 租户时区下的日期键 `YYYY-MM-DD`（与 rebateDateKey 完全一致的算法）。 */
export function statsDateKey(now: Date, offsetMin: number): string {
  return new Date(now.getTime() + offsetMin * 60_000).toISOString().slice(0, 10);
}

export type StatsPeriod = '7d' | '30d' | 'all';
export type StatsGranularity = 'day' | 'month';

export interface StatsBucket {
  /** 查询与合并使用的稳定键：日为 YYYY-MM-DD，月为 YYYY-MM。 */
  key: string;
  /** 图表与表格使用的短标签。 */
  label: string;
}

export interface StatsPlan {
  period: StatsPeriod;
  granularity: StatsGranularity;
  /** 图表序列的 UTC 半开区间。 */
  seriesStart: Date;
  seriesEnd: Date;
  /** 汇总起点；null 代表累计全部历史。 */
  summaryStart: Date | null;
  fromKey: string;
  toKey: string;
  buckets: StatsBucket[];
}

function keyToUtcStart(dateKey: string, offsetMin: number): Date {
  return new Date(Date.parse(`${dateKey}T00:00:00Z`) - offsetMin * 60_000);
}

/** 日期键平移 n 天。只做 UTC 字符串运算，不受运行机器时区影响。 */
export function shiftDateKey(dateKey: string, days: number): string {
  return new Date(Date.parse(`${dateKey}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** 月份键平移 n 月。 */
export function shiftMonthKey(monthKey: string, months: number): string {
  const year = Number(monthKey.slice(0, 4));
  const month = Number(monthKey.slice(5, 7)) - 1;
  return new Date(Date.UTC(year, month + months, 1)).toISOString().slice(0, 7);
}

export function statsPlan(period: StatsPeriod, now: Date, offsetMin: number): StatsPlan {
  const today = statsDateKey(now, offsetMin);
  const tomorrow = shiftDateKey(today, 1);

  if (period === 'all') {
    const currentMonth = today.slice(0, 7);
    const firstMonth = shiftMonthKey(currentMonth, -11);
    const buckets = Array.from({ length: 12 }, (_, i) => {
      const key = shiftMonthKey(firstMonth, i);
      return { key, label: `${Number(key.slice(5, 7))} 月` };
    });
    return {
      period,
      granularity: 'month',
      seriesStart: keyToUtcStart(`${firstMonth}-01`, offsetMin),
      seriesEnd: keyToUtcStart(tomorrow, offsetMin),
      summaryStart: null,
      fromKey: firstMonth,
      toKey: currentMonth,
      buckets,
    };
  }

  const count = period === '7d' ? 7 : 30;
  const firstDay = shiftDateKey(today, -(count - 1));
  const buckets = Array.from({ length: count }, (_, i) => {
    const key = shiftDateKey(firstDay, i);
    return { key, label: key.slice(5) };
  });
  const start = keyToUtcStart(firstDay, offsetMin);
  return {
    period,
    granularity: 'day',
    seriesStart: start,
    seriesEnd: keyToUtcStart(tomorrow, offsetMin),
    summaryStart: start,
    fromKey: firstDay,
    toKey: today,
    buckets,
  };
}
