/**
 * 报表时间窗的**口径纯层**(2026-08-11 用户拍板)。无 IO、无 `server-only`。
 *
 * ── 一句话口径 ────────────────────────────────────────────────────────────
 * **所有报表统计按「结算时区」切日/切周/切月,而结算时区 = 租户时区
 * (`tenantTzOffsetMin`,每租户可配,默认 UTC+8)。**
 *
 * 与返水日结、活动限领周期、租户概览的「今日」是**同一把尺子** ——
 * 运营在返水记录里看到的「8 月 11 日」和在报表里看到的「8 月 11 日」必须是同一天。
 *
 * ⚠️ **不要和 `cryptogameSettlement.SETTLE_TZ_OFFSET_MIN` 搞混**:那个是平台↔游戏方的
 * **商务**结算时区,写死 UTC+8、与租户配了什么无关,只管我们该付游戏方多少钱。
 * 两者今天数值相同(都是 480),但它们是两个概念 —— 某个租户改了时区之后就会分叉,
 * 而那时候**不许**有人把这两个常量互相替换。
 *
 * ── 改这一层之前先读 ──────────────────────────────────────────────────────
 * 换掉之前是三把尺子并存,而且都不对:
 *   · `tenantReports.sinceOf` 用 `setHours` = **服务器本地时区**;
 *   · `platformReports.sinceOf` 用 `setUTCHours` = **UTC**;
 *   · 归日的 `to_char(createdAt, 'YYYY-MM-DD')` 一律 **UTC**。
 * 三者互不一致、也都与返水日结不一致,而且**没有任何东西会报错** ——
 * 表现只是「同一笔钱在不同页面属于不同的一天」。
 */

/**
 * 租户没配时区时用的默认(UTC+8)。**全站取不到租户时区的每一处都必须回落到它。**
 *
 * 2026-08-12 复审实撞:这个数字原来在 5 个文件里各手写一遍,而营销执行器那三处写的是 `0`,
 * 于是同一个租户在「报表怎么归日」和「今天还能不能再领一次」两条路径上,
 * 用的是差 8 小时的两把尺子 —— 两边都不报错。
 *
 * 放在这个**纯层**而不是 `tenant.ts`,是因为两个客户端 Provider
 * (`SiteTime.tsx` / `adminTime.tsx`)的 context 默认值也要用它,
 * 而 `tenant.ts` 顶上有 `server-only`,客户端组件够不着 —— 够不着就会各自再抄一个数。
 *
 * **改这个值 = 改所有未配置租户的日界**,不是显示口径。
 */
export const DEFAULT_TZ_OFFSET_MIN = 480;

/** 租户时区里「那一天 00:00」对应的 UTC 时刻。 */
export function tzDayStartUtc(at: Date, tzOffsetMin: number): Date {
  const shifted = new Date(at.getTime() + tzOffsetMin * 60_000);
  const midnight = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate());
  return new Date(midnight - tzOffsetMin * 60_000);
}

/** 报表窗口的左界:**含今天**共 `days` 天,取最早那天的 00:00(租户时区)。 */
export function tzWindowStartUtc(now: Date, days: number, tzOffsetMin: number): Date {
  const d = Math.max(1, Math.min(365, Math.floor(days)));
  return new Date(tzDayStartUtc(now, tzOffsetMin).getTime() - (d - 1) * 86_400_000);
}

/**
 * 报表窗口的左界(按月):**含本月**共 `months` 个自然月,取最早那月 1 号 00:00(租户时区)。
 *
 * 月界不能像日界那样减固定毫秒 —— 每月天数不同。所以先在租户本地把年月退回去,再平移回 UTC。
 */
export function tzMonthStartUtc(now: Date, months: number, tzOffsetMin: number): Date {
  const m = Math.max(1, Math.min(60, Math.floor(months)));
  const shifted = new Date(now.getTime() + tzOffsetMin * 60_000);
  const first = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth() - (m - 1), 1);
  return new Date(first - tzOffsetMin * 60_000);
}

/**
 * SQL 里把时间列平移到租户本地再归日/归月时用的位移量(分钟 → interval)。
 *
 * **两个写法都必须用它,别再手写**:
 *   · 归组:`to_char(j."createdAt" + ${shiftSql(tz)}, 'YYYY-MM-DD')`
 *   · 边界:`j."createdAt" >= ${d}::timestamptz AT TIME ZONE 'UTC'`
 *
 * 后者是另一件事、同样不许省 —— 时间列是 `timestamp without time zone`(存 UTC 读数),
 * 而绑进来的 JS `Date` 会被当 `timestamptz`,比较前先渲染成**会话时区**的本地时间。
 * 生产会话时区是 `Asia/Kuala_Lumpur`(UTC+8),于是边界整整偏 8 小时,**且零报错**
 * (2026-08-11 实测:同一边界,Prisma 类型化查询数出 2 行,裸绑 Date 的 `$queryRaw` 数出 0 行)。
 */
export function tzShiftMinutes(tzOffsetMin: number): number {
  return Number.isFinite(tzOffsetMin) ? Math.floor(tzOffsetMin) : 480;
}
