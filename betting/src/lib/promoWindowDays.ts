// 活动起止**日期 ↔ 时刻**的唯一一对换算(X21 · PRD `2026-12-22-promo-window-tenant-days.md` §3.1)。
// 纯函数、无 IO、无 `server-only` —— 积木台(客户端)、回读卡、后台列表、申请拒绝文案都从这里取;
// 单测在 `test/promoWindowDays.test.ts`。
//
// 口径(PO D-736 题一 A):积木台只选「哪一天」,存的是**租户时区**里的
//   · `startsAt` = 开始日 00:00;
//   · `endsAt`   = 结束日**次日** 00:00(排他上界的写法,与周期终点同一种形状)。
// 于是日 / 周 / 月结算「运营以为的最后一期」的终点恰好 = `endsAt`,`windowEnded` 判它在期内(那一毫秒算期内),
// 判定代码一行不用动;事件类按事件时刻比,最后一天整天在内,次日 00:00 之后不在。
//
// 显示一侧按「结束时刻减 1 毫秒」切日 —— 只在 `windowDays` 这一处减,别处不许各写一句。
//
// ⚠️ 为什么不是 `dayjs(...).startOf('day')` / `endOf('day')`:那是**运营浏览器本地时区**,
// 三台电脑存出三个值(X18 §1 实测,最多差 13 小时);换算只许经 `tenantWallTime` / `tenantDayKey`。

import { wallToInstant } from './tenantWallTime';
import { tenantDayKey } from './cashbackPeriods';

/** 运营选的起止日(租户时区的日历日,`YYYY-MM-DD`);null = 不限。 */
export interface WindowDayPair { startDay: string | null; endDay: string | null }
/** 存进 `spec.window` 的起止时刻(ISO);null = 不限。 */
export interface WindowInstantPair { startsAt: string | null; endsAt: string | null }

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 租户 `day` 再往后 `plusDays` 天的 00:00(UTC 时刻)。`day` 不是一个真实存在的日历日 → null。 */
function tenantMidnight(day: string, plusDays: number, tzOffsetMin: number): Date | null {
  const m = DAY_RE.exec(day);
  if (!m) return null;
  const parts = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]), hour: 0, minute: 0, second: 0 };
  // 先认这一天本身:`2026-02-30` 这类会被 Date.UTC 进位成别的日子,认不出就不存(不悄悄挪一天)。
  const self = wallToInstant(parts, tzOffsetMin);
  if (Number.isNaN(self.getTime()) || tenantDayKey(self, tzOffsetMin) !== day) return null;
  return plusDays === 0 ? self : wallToInstant({ ...parts, day: parts.day + plusDays }, tzOffsetMin);
}

/**
 * 运营选的日子 → 存进 spec 的时刻。`startsAt` = 租户开始日 00:00,`endsAt` = 租户 (结束日 + 1 天) 00:00。
 * 任一为空(或不是真实日期)→ 对应为 null(= 不限)。
 */
export function windowFromDays(days: WindowDayPair, tzOffsetMin: number): WindowInstantPair {
  const start = days.startDay ? tenantMidnight(days.startDay, 0, tzOffsetMin) : null;
  const end = days.endDay ? tenantMidnight(days.endDay, 1, tzOffsetMin) : null;
  return { startsAt: start ? start.toISOString() : null, endsAt: end ? end.toISOString() : null };
}

/**
 * spec 里的时刻 → 显示用的日子(租户时区)。`startDay` = 开始时刻那天,`endDay` = **结束时刻减 1 毫秒**那天
 * (新存法的「次日 00:00」显示回运营选的那天;旧草稿的「当天 23:59:59.999」减 1ms 仍是同一天)。
 * 取不出有效时刻 → null。
 */
export function windowDays(w: WindowInstantPair, tzOffsetMin: number): WindowDayPair {
  const at = (iso: string | null, minusMs: number): string | null => {
    if (!iso) return null;
    const t = new Date(iso).getTime();
    return Number.isNaN(t) ? null : tenantDayKey(new Date(t - minusMs), tzOffsetMin);
  };
  return { startDay: at(w.startsAt, 0), endDay: at(w.endsAt, 1) };
}
