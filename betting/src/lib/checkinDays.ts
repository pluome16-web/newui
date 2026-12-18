// 签到的**日界判据**。纯函数、无 IO、无 `server-only` —— 单测在 `test/checkinDays.test.ts`。
//
// ── 为什么单独成文件 ──────────────────────────────────────────────────────
// 这两条判据决定**连续签到天数**,而天数决定发多少钱(第 7 天是第 1 天的 8 倍)。
// 它们原来长在 `checkin.ts` 里,而那个文件顶上有 `import 'server-only'` ——
// 在 `tsx --test` 下 import 它会让**整个测试文件中止**,也就是说写了测试也是零执行,
// 而汇总只报 fail 数、看不出来(纪律 ②ᶜ:发现某个承重函数「没有测试」时,
// 先问一句是没人写、还是写了跑不起来)。
//
// ── 口径 ──────────────────────────────────────────────────────────────────
// 一律按**租户时区**切日(ADR-42)。签到是「日历期」,不是滚动窗 ——
// 玩家在站点日里签到一次,而站点日是租户配的那个时区的一天。

import { tzDayStartUtc } from './reportWindow';
import { tenantDayKey } from './cashbackPeriods';

/** 租户时区里的日期键 `YYYY-MM-DD`。**日键与日界必须同源**,否则会出现
 *  「判定说是同一天、而键是两个」这种自相矛盾的状态。 */
export function checkinDayKey(at: Date, tzOffsetMin: number): string {
  return tenantDayKey(at, tzOffsetMin);
}

/** 两个时刻是不是租户钟的同一天。这是「今天签过没」的**第一道闸**。 */
export function isSameCheckinDay(a: Date, b: Date, tzOffsetMin: number): boolean {
  return checkinDayKey(a, tzOffsetMin) === checkinDayKey(b, tzOffsetMin);
}

/**
 * `prev` 是不是租户钟的「昨天」。这条决定**连续天数续上还是断掉**。
 *
 * 做法是从租户钟的今天零点往回一整天,再比日键 ——
 * **不能写 `setDate(now.getDate() - 1)`**,那是服务器钟的日期减一:
 * 在 UTC-5 的租户下,北京时间白天的那几个小时里它会算出错误的「昨天」,
 * 表现是玩家连签多日却被打回第 1 天(越连越掉,且没有任何报错)。
 */
export function isPrevCheckinDay(prev: Date, now: Date, tzOffsetMin: number): boolean {
  const yesterday = new Date(tzDayStartUtc(now, tzOffsetMin).getTime() - 86_400_000);
  return isSameCheckinDay(prev, yesterday, tzOffsetMin);
}

// ── 奖励档口径(2026-08-14 从 checkin.ts 搬来) ─────────────────────────────
//
// **为什么必须住在这个文件**:`checkin.ts` 第 1 行是 `import 'server-only'`,
// 测试文件 import 它会在 import 阶段整个中止,表现只是「总用例数少了几条」——
// 决定发多少钱的判定放在那边等于零覆盖且不报错(纪律 ②ᶜ)。

/** 某个连签数落在第几档:爬 1..7,满了停在 7。 */
export function rewardDay(streak: number): number {
  return Math.min(Math.max(streak, 1), 7);
}

/**
 * **下一次**签到会落在第几档(1..7)。
 *
 * 勘误(2026-08-14):这条口径原来内联在 `getCheckinStatus` 里,而「今天已签」那一支
 * 忘了 +1,于是返回的是**当前这一档**。字段名叫 `nextDay`、注释写着「下一次」、
 * 类型也对 —— 只有拿真实取值跑一遍才看得出来,所以它一直活到 ai-support 侧
 * 做字段对账才被发现(连签 3 天的玩家,AI 播报「下次奖励 300」,页面第 4 天是 400)。
 *
 * 三种情形就是全部:
 * - 今天已签 → 下一次是**明天**,连签数 +1;
 * - 今天没签、昨天签了 → 接得上,同样 +1;
 * - 断签 / 从没签过 → 下一次从第 1 天重来。
 */
export function nextRewardDay(
  currentStreak: number, claimedToday: boolean, claimedYesterday: boolean,
): number {
  return rewardDay(claimedToday || claimedYesterday ? currentStreak + 1 : 1);
}
