// 大模型用量的周期键(2026-08-02)。**纯函数,无 IO,可单测。**
//
// ── 为什么这件小事要单独一个模块 ──────────────────────────────────────────
// 本项目为「周期键」付过一次 P0 代价(#219):亏损返现的周期键写成「今天往回 7 天」,
// 键**每天前移**、窗口重叠 6 天 —— 两级幂等锚只防同 key 重放,于是全部失配,
// 周返现被按天重发最多 7 次,而且是在生产上跑着的时候才被发现。
//
// 那次留下的判据一句话就能用:
//   **「同一份输入在明天跑,键会变吗?」变了就是错的。**
//
// 所以这里的月度上限锚在**自然月**,不是"最近 30 天"。
// 与 `cashbackPeriods.ts` 同一形态:口径抽进无 IO 的纯模块,断言写在行为上。
//
// ── 时区口径 ──────────────────────────────────────────────────────────────
// 按**租户时区**的自然月,不是 UTC 自然月。理由:这个数字是给租户运营看的,
// 他说「这个月」指的是他日历上的这个月。偏移量来源与返水/签到/报表一致
// (`tenantTzOffsetMin`,东为正,默认 UTC+8)。

/**
 * 用量周期键,形如 `2026-08`。
 *
 * @param now 当前时刻(UTC 的 Date)
 * @param tzOffsetMin 租户时区偏移(分钟,东为正;UTC+8 = 480)
 */
export function usageMonthKey(now: Date, tzOffsetMin: number): string {
  // 把 UTC 时刻搬到租户本地墙上时间,再取年月。**只用 getUTC* 系列** ——
  // 用 getMonth() 会把服务器自己的时区混进来,同一份输入换台机器跑出两个键。
  const local = new Date(now.getTime() + tzOffsetMin * 60_000);
  const y = local.getUTCFullYear();
  const m = String(local.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

/**
 * 该周期键对应的 UTC 时间窗 `[start, end)`。查流水时用它,
 * **不要在查询侧另算一遍** —— 键与窗各算一次,就是同一个事实的两套算法。
 */
export function monthWindow(key: string, tzOffsetMin: number): { start: Date; end: Date } {
  const m = /^(\d{4})-(\d{2})$/.exec(key);
  if (!m) throw new Error(`周期键格式错误:${key}`);
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  // 本地月初 → 减去偏移得到 UTC 时刻
  const start = new Date(Date.UTC(y, mo, 1) - tzOffsetMin * 60_000);
  const end = new Date(Date.UTC(y, mo + 1, 1) - tzOffsetMin * 60_000);
  return { start, end };
}
