// 三方注单拉取的**补拉游标**(纯函数、无 IO)。战役「三方游戏修复」T02,盘点 #13。
//
// ── 它补的是哪个洞 ────────────────────────────────────────────────────────────
// 两家注单拉取原来**只拉昨天**。常驻进程停两天再恢复,中间的日子永久缺第二份账:
// EliteHubz 那几天勾对落「未核对」、不亮灯,几天后滑出回看窗口;cryptogame 完全静默。
//
// ── 口径 ──────────────────────────────────────────────────────────────────────
// · 游标 = **上次成功拉到的那一天**(`YYYY-MM-DD`,各家按自己的归日口径:cryptogame 按结算时区、
//   EliteHubz 按 GMT+0),存 `SystemState`,每成功拉完一天推一次;
// · 本轮要拉:游标之后一天 → 昨天;**昨天总是重拉一次**(与改造前每天拉昨天的行为一致,重跑靠唯一键幂等);
// · **一轮最多补 7 天**(与 cryptogame 日单回看 7 天同口径)。更早的日子算「超期」:不再拉,
//   列进 summary 亮黄 —— 它们是连续的一段(游标之后到窗口之前),所以只给首尾与天数,
//   不给整张清单(summary 进 `SystemState` 时截 2000 字,一年的日期列表会把整条结果截成坏 JSON);
// · **没有游标**(首次部署)→ 只拉昨天,不往回补:没有依据知道之前哪几天缺,补 7 天是替产品决定回填历史。

/** 一轮最多往回补几天。 */
export const PULL_CATCHUP_MAX_DAYS = 7;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** `YYYY-MM-DD` ± n 天(按 UTC 日历算,与各家归日口径无关 —— 只做日期串运算)。 */
export function shiftDayKey(day: string, n: number): string {
  const [y, m, d] = day.split('-').map((s) => Number.parseInt(s, 10));
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** 是不是一个真实存在的日期串(`2026-02-30` 这类不算)。 */
export function isDayKey(s: unknown): s is string {
  return typeof s === 'string' && DAY_RE.test(s) && shiftDayKey(s, 0) === s;
}

export interface PullPlan {
  /** 本轮按顺序要拉的日子(升序,至少一天 = 昨天)。 */
  days: string[];
  /** 超过补拉窗口、本轮不再拉的天数。 */
  missedDayCount: number;
  missedFrom: string | null;
  missedTo: string | null;
}

export function pullPlan(cursor: string | null | undefined, yesterday: string, maxDays = PULL_CATCHUP_MAX_DAYS): PullPlan {
  const none = { missedDayCount: 0, missedFrom: null, missedTo: null };
  if (!isDayKey(cursor) || cursor >= yesterday) return { days: [yesterday], ...none };
  const all: string[] = [];
  for (let d = shiftDayKey(cursor, 1); d <= yesterday; d = shiftDayKey(d, 1)) all.push(d);
  if (all.length <= maxDays) return { days: all, ...none };
  const missed = all.slice(0, all.length - maxDays);
  return {
    days: all.slice(-maxDays),
    missedDayCount: missed.length,
    missedFrom: missed[0],
    missedTo: missed[missed.length - 1],
  };
}
