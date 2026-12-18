// 活动的**每日时段 / 星期**判定(积木台批 3,2026-09-12)。
//
// **纯层:无 IO、无 prisma、无 server-only** —— 时间判定是最容易写错又最难事后发现的一类,
// 必须能喂真实时刻跑断言(纪律 ②ˣ)。
//
// ── 它回答一件事 ──────────────────────────────────────────────────────────
// 「这一刻」落不落在活动允许的时段里。与起止日期(`window.startsAt/endsAt`)是两回事:
// 那个管「活动哪天开始哪天结束」,这个管「每天的哪几个小时、每周的哪几天」。
//
// ── 两个只有实测才会撞见的坑 ────────────────────────────────────────────────
// ① **跨夜时段**:`22:00–02:00` 是合法的,而且是最常见的一种(夜场加成)。
//    按 `from <= t && t < to` 写的话它恒为假 —— 活动配得出来、一分不发、零报错。
// ② **星期要按租户时区算,不是按服务器**。UTC+8 的凌晨 1 点在 UTC 还是前一天,
//    「只在周六发」的活动会在周五深夜误发、周六深夜漏发。本项目在日界上栽过一次 P0
//    (亏损返现的周期键,#219),判据就是「同一份输入在明天跑,结果会变吗」。

/** 时段:`from`/`to` 是租户本地的分钟数(0–1439)。`from === to` 视为**整天**。 */
export interface DailyWindow {
  /** 起(含),租户本地零点起的分钟数。 */
  fromMin: number;
  /** 止(不含)。**小于 `fromMin` 表示跨夜**,如 22:00→02:00。 */
  toMin: number;
}

/** 0 = 周日 … 6 = 周六。与 `Date.getUTCDay()` 同一套编号,避免两套编号互相翻译。 */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export const WEEKDAY_LABELS: readonly string[] = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/** 一天有多少分钟 —— 跨夜判定要用它绕回来。 */
const DAY_MIN = 24 * 60;

/** 把某个时刻换算成**租户本地**的「星期几 + 当天第几分钟」。 */
export function localParts(at: Date, tzOffsetMin: number): { weekday: Weekday; minuteOfDay: number } {
  const shifted = new Date(at.getTime() + tzOffsetMin * 60_000);
  return {
    weekday: shifted.getUTCDay() as Weekday,
    minuteOfDay: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
  };
}

/**
 * 这一刻在不在时段里。
 *
 * **跨夜按「绕回来」判**,不是按大小判:`22:00–02:00` 覆盖的是 22:00→23:59 与 00:00→01:59。
 */
export function inDailyWindow(w: DailyWindow, minuteOfDay: number): boolean {
  const from = norm(w.fromMin);
  const to = norm(w.toMin);
  if (from === to) return true;              // 整天
  if (from < to) return minuteOfDay >= from && minuteOfDay < to;
  return minuteOfDay >= from || minuteOfDay < to;  // 跨夜
}

function norm(m: number): number {
  if (!Number.isFinite(m)) return 0;
  const v = Math.trunc(m) % DAY_MIN;
  return v < 0 ? v + DAY_MIN : v;
}

/**
 * 时段 + 星期一起判。两者都没配 = 恒通过(绝大多数活动是这样,不该为此付任何代价)。
 *
 * ⚠️ **空的星期数组视为「不限」,不是「一天都不发」。** 后者的形态是运营把勾全取消之后
 * 活动静默停发,而他以为自己只是清空了一个可选项。要停发有「暂停」这个明确动作。
 */
export function inSchedule(
  at: Date,
  tzOffsetMin: number,
  sched: { daily?: DailyWindow | null; weekdays?: readonly number[] | null } | null | undefined,
): boolean {
  if (!sched) return true;
  const { weekday, minuteOfDay } = localParts(at, tzOffsetMin);
  if (sched.weekdays && sched.weekdays.length > 0 && !sched.weekdays.includes(weekday)) return false;
  if (sched.daily && !inDailyWindow(sched.daily, minuteOfDay)) return false;
  return true;
}

/** `HH:MM` → 分钟数。解析不了返回 null(调用方按「没配」处理,不猜 0 点)。 */
export function parseHHMM(s: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const h = Number(m[1]); const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/** 分钟数 → `HH:MM`,给界面与条款用。 */
export function formatHHMM(min: number): string {
  const v = norm(min);
  return `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`;
}

/**
 * 给玩家/运营看的那句话。**跨夜要说出来** —— 「22:00 到 02:00」看起来像笔误,
 * 不点明「次日」的话运营会以为自己配错了,玩家也会以为活动当天就结束。
 */
export function scheduleText(
  sched: { daily?: DailyWindow | null; weekdays?: readonly number[] | null } | null | undefined,
): string | null {
  if (!sched) return null;
  const parts: string[] = [];
  if (sched.weekdays && sched.weekdays.length > 0) {
    const days = [...sched.weekdays].sort((a, b) => a - b).map((d) => WEEKDAY_LABELS[d] ?? `周${d}`);
    parts.push(`每${days.join('、').replace(/周/g, '')}`.replace('每', '每周 '));
  }
  if (sched.daily) {
    const from = formatHHMM(sched.daily.fromMin);
    const to = formatHHMM(sched.daily.toMin);
    if (norm(sched.daily.fromMin) === norm(sched.daily.toMin)) {
      // 整天:不说时段,免得写出「00:00 到 00:00」这种看不懂的话。
    } else if (norm(sched.daily.toMin) < norm(sched.daily.fromMin)) {
      parts.push(sched.weekdays?.length ? `当天 00:00 到 ${to}、${from} 到 24:00` : `${from} 到次日 ${to}`);
    } else {
      parts.push(`${from} 到 ${to}`);
    }
  }
  return parts.length ? parts.join(' ') : null;
}
