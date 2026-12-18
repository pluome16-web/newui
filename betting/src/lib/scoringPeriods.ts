// 客户评级的**日历窗口与周期键**(PRD docs/prd/2026-09-14-advanced-scoring.md §3.1)。
// 无 IO、无 server-only —— 决定等级的逻辑不许长在带 server-only 的文件里
// (.claude/rules/change-discipline.md ②ᶜ:那等于零单测且不报错)。
//
// ── 为什么不直接用 reportWindow / cashbackPeriods 里的同名工具 ────────────────
// 那两个文件都带 `server-only`,而本模块会被后台页面(客户端组件)引用。
// `test/clientBundleSafety.test.ts` 从每个 'use client' 出发走引用闭包,
// 碰到 `server-only` 就红 —— 那道守卫是一次生产停机换来的,不绕。
// 代价是 `dayKeyOf` 与 `cashbackPeriods.tenantDayKey` 是同一段逻辑的两份实现;
// `test/scoringPeriods.test.ts` 拿两边对同一批输入**交叉验证**钉住
// (测试文件不是客户端组件,能同时 import 两边)。
//
// ── 为什么锚日历而不是「从此刻往回数」 ──────────────────────────────────────
// 来源规格要求同一份快照能复算出同一个分数;而且本项目为「周期键锚在此刻」
// 兑现过一次 P0(#219:WEEKLY 键写成「今天往回 7 天」→ 键每天前移、窗口重叠 6 天
// → 周返现被按天重发最多 7 次,生产上已在跑)。
// 判据:**同一份输入在明天跑,键会变吗?** 月度键不变、日窗口整体平移一天。
//
// ⚠️ **本模块不提供时区默认值**,`tzOffsetMin` 一律由调用方传
// (服务端从 `tenantTzOffsetMin(tenant)` 取)。`tenant.ts` 里写着理由:
// 两处默认值一旦分叉,同一个租户在两条路径上会归到不同的日,而这不会报错。

/** 租户时区里 `at` 落在哪一天,返回日期键 "YYYY-MM-DD"。 */
export function dayKeyOf(at: Date, tzOffsetMin: number): string {
  const t = new Date(at.getTime() + tzOffsetMin * 60_000);
  const y = t.getUTCFullYear();
  const m = String(t.getUTCMonth() + 1).padStart(2, '0');
  const d = String(t.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** 日期键平移 n 天(n 可负)。走 UTC 毫秒,不受本机时区影响。 */
export function addDays(dateKey: string, n: number): string {
  return new Date(Date.parse(`${dateKey}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/**
 * 月度评审的周期键 "YYYY-MM"。
 *
 * 这是评审的**幂等锚**:同一期第二次跑必须短路。不锚的话一个月跑两次,
 * `downgradeStreak` 加两次 →「降级要连续两次评审」当场失效,一次就把人降了,
 * 而那正是它要防的事(PRD §3.5②)。
 */
export function reviewPeriodOf(dateKey: string): string {
  return dateKey.slice(0, 7);
}

/** 来源规格 §2.1 的五个统计窗口。 */
export type ScoringWindow = 'w0' | 'w1' | 'w2' | 'm30' | 'h90';

export const SCORING_WINDOWS: readonly ScoringWindow[] = ['w0', 'w1', 'w2', 'm30', 'h90'] as const;

/** 每个窗口往前推多少天。`[起, 止)`,以截止点 D 为 0。 */
const SPAN: Record<ScoringWindow, { from: number; to: number }> = {
  w0: { from: -7, to: 0 }, // 最近完整七天
  w1: { from: -14, to: -7 }, // 前一个七天
  w2: { from: -21, to: -14 }, // 再前一个七天
  m30: { from: -30, to: 0 }, // 滚动月,不是自然月
  h90: { from: -90, to: 0 }, // 关系时长封顶与历史参考
};

/**
 * 窗口的**含端日期键**对:`toKey` 是窗口里最后那一天,不是右开边界。
 *
 * `asOfKey` 是截止点 D 所在的那一天 —— 窗口**不含 D 当天**,
 * 因为 D 当天还没过完,把它算进来会让同一个玩家的分数在一天之内不断变,
 * 而「同一个 D 出同一个分」是可复算的前提。
 */
export function windowKeys(asOfKey: string, w: ScoringWindow): { fromKey: string; toKey: string } {
  const s = SPAN[w];
  return { fromKey: addDays(asOfKey, s.from), toKey: addDays(asOfKey, s.to - 1) };
}

/**
 * 窗口的 UTC 时刻区间 `[gte, lt)`,直接喂给 Prisma 的 where。
 *
 * 两端都经 `asOfUtc`(「那一天的租户零点」);`toKey` 是含端的,所以右开边界取它的次日零点。
 * 与 `fundsListSpec.dateRangeToUtc` 是同一段换算 —— 那边带 `undefined` 返回、
 * 收窄它就得抛错,而这里的日期键全部由本模块自己生成、不可能非法。
 * 一致性由 `test/scoringPeriods.test.ts` 拿两边**交叉验证**钉住。
 */
export function windowRange(
  asOfKey: string,
  w: ScoringWindow,
  tzOffsetMin: number,
): { gte: Date; lt: Date } {
  const { fromKey, toKey } = windowKeys(asOfKey, w);
  return { gte: asOfUtc(fromKey, tzOffsetMin), lt: asOfUtc(addDays(toKey, 1), tzOffsetMin) };
}

/** 截止点 D 本身的 UTC 时刻(租户时区当日 00:00)。存进 UserScoreHistory.asOfDate。 */
export function asOfUtc(asOfKey: string, tzOffsetMin: number): Date {
  return new Date(Date.parse(`${asOfKey}T00:00:00.000Z`) - tzOffsetMin * 60_000);
}

/**
 * 两个日期键相差几天(后 − 前)。用于关系时长与「首次真钱下注满 30 天没有」。
 * 两端都按 UTC 午夜算,所以不受夏令时影响 —— 日期键本身已经是租户本地的了。
 */
export function daysBetween(fromKey: string, toKey: string): number {
  return Math.round((Date.parse(`${toKey}T00:00:00Z`) - Date.parse(`${fromKey}T00:00:00Z`)) / 86_400_000);
}
