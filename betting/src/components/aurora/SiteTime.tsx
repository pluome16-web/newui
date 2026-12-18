'use client';

import { createContext, useContext } from 'react';
import { siteDate, siteDateTime, siteDateTimeSec, siteShort, siteTzLabel } from '@/lib/siteTime';
import { DEFAULT_TZ_OFFSET_MIN } from '@/lib/reportWindow';

// 玩家端的**站点时区**注入(ADR-42 批四,2026-08-12)。
//
// ── 为什么用 context 而不是逐页传 prop ────────────────────────────────────
// 时间显示的落点有十几处,散在 VIP / 推广 / 钱包 / 站内信 / 安全中心 / 游戏页 /
// 奖金面板里,而它们大多是**深层的客户端组件** —— 逐层传 prop 的话,
// 中间任何一层忘了往下传,那一处就会静默退回默认值(而默认值恰好是 UTC+8,
// 在今天与真值相同,所以看不出来)。context 让「忘了传」变成拿不到值。
//
// ⚠️ 这里只放**显示**用的时区。任何判定(签到日、限额窗口、活动截止)都在服务端
// 按租户时区算好再下发 —— 客户端拿到的是结论,不是重算的输入(ADR-42 三层分离)。

const SiteTzContext = createContext<number>(DEFAULT_TZ_OFFSET_MIN);

export function SiteTimeProvider({ tzOffsetMin, children }: { tzOffsetMin: number; children: React.ReactNode }) {
  return <SiteTzContext.Provider value={tzOffsetMin}>{children}</SiteTzContext.Provider>;
}

/**
 * 玩家端格式化时间的**唯一入口**。
 *
 * 返回的每个函数都已经绑好站点时区,调用处只管传时刻 ——
 * 这样「忘了传时区」在类型上就不可能发生。
 */
export function useSiteTime() {
  const tz = useContext(SiteTzContext);
  return {
    tzOffsetMin: tz,
    /** `UTC+8`。放在页脚/表头,让玩家知道这些时间按哪个钟。 */
    tzLabel: siteTzLabel(tz),
    /** `2026-08-12` */
    date: (at: Date | string | number) => siteDate(at, tz),
    /** `2026-08-12 14:32` */
    dateTime: (at: Date | string | number) => siteDateTime(at, tz),
    /** `2026-08-12 14:32:05` —— 只给需要精确到秒的地方 */
    dateTimeSec: (at: Date | string | number) => siteDateTimeSec(at, tz),
    /** `08-12 14:32` —— 列表里放不下整串时用 */
    short: (at: Date | string | number) => siteShort(at, tz),
  };
}
