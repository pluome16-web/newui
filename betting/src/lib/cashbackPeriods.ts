// 亏损返现的**周期边界与幂等键**。纯函数、无 IO、无 `server-only` —— 单测在
// `test/cashbackPeriods.test.ts`。与 `vipPeriods.ts` 同一取向:周期口径是资金正确性的
// 承重件,必须能被单测直接钉住,而不是藏在带 `server-only` 的服务层里靠 E2E 侧面覆盖。
//
// **这里是窗口口径的唯一权威**(`cashback.ts` 的 settleCashback 与 L3 的
// netLossPopulation → promoSweep / promoSweepExecutor 全部经此函数取键)。任何在别处
// 重算窗口的做法,差一秒跨天就是不同的幂等锚。

import { tzDayStartUtc } from './reportWindow';

// ── 周期边界:按**租户时区**切(2026-08-12,ADR-42 批六)────────────────────────
//
// 这之前跑的是**服务器进程时区**(`setHours` / `getFullYear` 一族,已删)。
// 那意味着换一台机器部署,同一个租户的「上一周」就悄悄换成七天里的另一段 ——
// 而周期键编码在幂等锚里,失配的表现是**同一期返现重发一遍**(#219 那次 P0 的形态)。
//
// 迁移是**恒等变换**:迁移当天服务器钟与唯一租户的钟都是 UTC+8,
// `scripts/tz-migration-parity.ts` 对现网租户 × 最近 90 天 × 每 3 小时逐字节对拍通过。
// 那个脚本里冻结着旧实现的快照,任何时候都能重新复核这次迁移。
//
// ⚠️ **为什么不是"改用下面 tenantWeekKey 那一族"**(2026-08-12 复审拦下的一版错误改法):
// 两族**形状不同** —— 这里返回 `{start, end, key}` 且键里**编码了窗口的起止日期**
// (`W:2026-08-03~2026-08-09`),而 `tenantWeekKey` 只返回 `2026-08-03`。
// 直接替换会让键当场变形 → 生产存量锚全部失配 → 重发。
// **判据:加参数、换算术,不换形状。**
//
// 周期口径的其余理由(为什么锚在日历边界、为什么允许周中补跑)见 `previousPeriodTz`。

/** 租户时区里「本周一 00:00」对应的 UTC 时刻:先取当天零点,再往回退 isoIdx 天。
 *  固定偏移(ADR-42 规则 2:不支持夏令时)下,退整天数不会有 23/25 小时的日。 */
function tzWeekStartUtc(at: Date, tzOffsetMin: number): Date {
  const shifted = new Date(at.getTime() + tzOffsetMin * 60_000); // 租户墙钟
  const isoIdx = (shifted.getUTCDay() + 6) % 7; // 0=Mon … 6=Sun(按租户墙钟读星期)
  return new Date(tzDayStartUtc(at, tzOffsetMin).getTime() - isoIdx * 86_400_000);
}

/** 租户墙钟的**本月 1 日 00:00**,以 UTC 时刻表示。
 *
 *  ⚠️ **不能照 `tzWeekStartUtc` 那样「退整天数」** —— 月长不固定(28/29/30/31),
 *  退 30 天在 2 月会退到上上个月。这里按租户墙钟读出年月,再拼回 1 日零点:
 *  `Date.UTC(y, m, 1)` 得到的是"租户墙钟的月初"对应的偏移时刻,减回偏移才是 UTC。
 *  固定偏移(ADR-42 规则 2:不支持夏令时)下这个来回是精确的。 */
function tzMonthStartUtc(at: Date, tzOffsetMin: number): Date {
  const shifted = new Date(at.getTime() + tzOffsetMin * 60_000); // 租户墙钟
  const monthStartShifted = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), 1);
  return new Date(monthStartShifted - tzOffsetMin * 60_000);
}

/**
 * 待结算的**上一个完整周期**(刚结束的那天/那周)及其幂等键 —— **按租户时区切**。
 *
 * **周期键必须锚在日历边界上,不能锚在「今天」**(审查 #219)。曾经的实现把 WEEKLY 的窗口写成
 * 「今天 00:00 往回 7 天」,于是键每天前移一天、窗口重叠 6 天:同一笔净亏落进 7 个滚动窗口,
 * 而两级幂等锚(`BonusGrant(campaignId, sourceRef)` 与 L3 的 `promo:{ruleId}:{periodKey}:{userId}`)
 * **都只防同 key 重放** —— 键一变全部失效,周返现被按天重发最多 7 次。`promo-sweep-settle`
 * 是每小时 tick,所以那是每天都会发生的**确定性**多发,不是竞态。
 *
 * WEEKLY 锚到 ISO 自然周:窗口 = 上一个完整周 `[上周一, 本周一)`。两个后果都是要的:
 *   ① 一整周内键恒定 → 每小时重跑幂等(与 DAILY 的性质对齐);
 *   ② **不要求 job 必须在周一那天跑成功** —— 周中任何一天补跑拿到的都是同一个键、同一个窗口。
 *      按「只在结算日当天才结算」写(VIP 周/月礼金那种)会在周一停机时永久漏发一整周,不可取。
 *
 * `tzOffsetMin` 取自 `tenantTzOffsetMin`(服务端经 `reportTzOf(tenantId)`),默认 +480。
 * **是必填参数,没有默认值** —— 给它一个默认值就等于给了一条"忘了传也能跑"的路,
 * 而那条路上的租户会按别人的日历结算(纪律:fail-closed 优先于省事)。
 */
export function previousPeriodTz(
  period: string,
  now: Date,
  tzOffsetMin: number,
): { start: Date; end: Date; key: string } {
  if (period === 'DAILY') {
    const end = tzDayStartUtc(now, tzOffsetMin); // 租户的今天 00:00 — 排他上界
    const start = new Date(end.getTime() - 86_400_000);
    return { start, end, key: `D:${tenantDayKey(start, tzOffsetMin)}` };
  }
  // MONTHLY(2026-09-20,「累计净存款」人群):窗口 = 上一个完整自然月
  // `[上月1日00:00, 本月1日00:00)`,键 `M:YYYY-MM`。
  //
  // ⚠️ **这一档必须与 zod 的 period 枚举同批加。** 本函数的收尾是**无条件**落周的
  // (下面那三行没有 `if`),所以只往枚举里加 `'MONTHLY'` 而不加这一档,
  // 表现是**月活动按上周结算、而幂等键写着月份** —— 零报错,对账才看得出来。
  // `test/cashbackPeriods.test.ts` 那条「未知 period 按 WEEKLY 处理」的守卫守着这个口子:
  // 加枚举不加分支时它仍绿(MONTHLY 确实被当成未知了),所以**本档要自己带一条正向断言**。
  if (period === 'MONTHLY') {
    const end = tzMonthStartUtc(now, tzOffsetMin);          // 租户的本月 1 日 00:00 — 排他上界
    const start = tzMonthStartUtc(new Date(end.getTime() - 1), tzOffsetMin); // 上月 1 日 00:00
    return { start, end, key: `M:${tenantMonthKey(start, tzOffsetMin)}` };
  }
  const end = tzWeekStartUtc(now, tzOffsetMin); // 租户的本周一 00:00
  const start = new Date(end.getTime() - 7 * 86_400_000); // 上周一 00:00
  const lastDay = new Date(end.getTime() - 86_400_000); // 上周日
  return {
    start,
    end,
    key: `W:${tenantDayKey(start, tzOffsetMin)}~${tenantDayKey(lastDay, tzOffsetMin)}`,
  };
}

/**
 * **此刻所在的那一期**(租户时区的今天 / 本周 / 本月)及其幂等键 —— 等这一期走完,
 * `previousPeriodTz` 取到的「上一期」就是它,逐字相等(X21b)。`end` 同样是排他上界。
 *
 * 玩家页「本期累计 / 预计返现」用它:预计金额的窗口必须与将来真正结算的那一期是同一段。
 *
 * **不另写周期算法**:本期起点 = 上一期终点;再往后挪到必然落在下一期里的一刻,让 `previousPeriodTz`
 * 自己给出起止与键。月长 28–31 天,月初 + 32 天必在下个月(与 `periodBoundsOfKey` 同一取法)。
 * `tzOffsetMin` 必填,理由同上。
 */
export function currentPeriodTz(
  period: string,
  now: Date,
  tzOffsetMin: number,
): { start: Date; end: Date; key: string } {
  const start = previousPeriodTz(period, now, tzOffsetMin).end;
  const daysIntoNext = period === 'DAILY' ? 1 : period === 'MONTHLY' ? 32 : 7;
  return previousPeriodTz(period, new Date(start.getTime() + daysIntoNext * 86_400_000), tzOffsetMin);
}

/**
 * `previousPeriodTz` 的**逆**:周期键 + 租户时区 → 那一期的 `{ start, end }`(`end` 排他)。
 * 认不出的键返回 `null`,**调用方按「不在活动时间内」拒(fail-closed)**,不许兜底成某一期。
 *
 * 2026-12-21(X17b · PRD `2026-12-21-promo-application-window.md` §5,PO Q3a = B):申请制的
 * 「提交审批」「审批执行」手里只有申请单上的 `periodKey`,要判「那一期的终点在不在活动时间内」
 * 就得从键反解起止。**放在这里而不是入口各写一份键解析**:周期口径是单源(#219 的学费)。
 *
 * 做法:按键的前缀与日期算出**候选起点**,再让 `previousPeriodTz` 在下一期里取一次「上一期」,
 * **必须逐字得回同一个键、同一个起点**才认 —— 于是 `D:2026-02-30`(日期被 Date.UTC 进位)、
 * 不是周一的 `W:`、两端对不上的 `W:a~b` 一律认不出(null),而不是被悄悄算成相邻的一期。
 * 往返单测见 `test/cashbackPeriods.test.ts`(DAILY / WEEKLY / MONTHLY × 三种偏移,含跨月 / 跨年)。
 */
export function periodBoundsOfKey(periodKey: string, tzOffsetMin: number): { start: Date; end: Date } | null {
  const shift = tzOffsetMin * 60_000;
  const ymd = (y: string, m: string, d: string) => new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)) - shift);
  let period: 'DAILY' | 'WEEKLY' | 'MONTHLY';
  let start: Date;
  let nextAnchor: Date; // 落在「下一期」里的任一时刻 —— previousPeriodTz 在这里取到的上一期就是本期
  let m: RegExpExecArray | null;
  if ((m = /^D:(\d{4})-(\d{2})-(\d{2})$/.exec(periodKey))) {
    period = 'DAILY';
    start = ymd(m[1], m[2], m[3]);
    nextAnchor = new Date(start.getTime() + 86_400_000);
  } else if ((m = /^W:(\d{4})-(\d{2})-(\d{2})~\d{4}-\d{2}-\d{2}$/.exec(periodKey))) {
    period = 'WEEKLY';
    start = ymd(m[1], m[2], m[3]);
    nextAnchor = new Date(start.getTime() + 7 * 86_400_000);
  } else if ((m = /^M:(\d{4})-(\d{2})$/.exec(periodKey))) {
    period = 'MONTHLY';
    start = ymd(m[1], m[2], '1');
    // 月长 28–31 天:月初 + 32 天必然落在下一个月里(下一个月至少 28 天)。
    nextAnchor = new Date(start.getTime() + 32 * 86_400_000);
  } else {
    return null;
  }
  if (Number.isNaN(start.getTime())) return null;
  const p = previousPeriodTz(period, nextAnchor, tzOffsetMin);
  if (p.key !== periodKey || p.start.getTime() !== start.getTime()) return null;
  return { start: p.start, end: p.end };
}

// ── 日期键一族 ────────────────────────────────────────────────────────────────
//
// 语义:**把时刻平移到租户本地,然后按 UTC 读出年月日** —— 平移一次,只读一次。
// 绝不要先加偏移再调一个自己也读本地时间的函数,那会叠加两次偏移。
//
// 放在同一个文件里是有意的:周期口径必须是单源(#219 的学费),
// 守卫钉「周期边界计算只在这个文件里出现」。
//
// **勘误(2026-08-12,ADR-42 复审)**:本段原文写着「上面那三个函数是服务器本地时区口径
// (`setHours`/`getFullYear`),返现一直这么用,逐字不动」—— 那一族已在批六整个删除,
// 上面现在只有 `previousPeriodTz`(收租户时区)。留着旧说明会让下一个人以为
// 文件里还有一份服务器钟实现,从而不敢改、或者去找一个不存在的东西。

/** 租户本地日期键 `YYYY-MM-DD`。`tzOffsetMin` 取自 `tenantTzOffsetMin`(默认 +480)。 */
export function tenantDayKey(at: Date, tzOffsetMin: number): string {
  const t = new Date(at.getTime() + tzOffsetMin * 60_000);
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;
}

/** 租户本地 ISO 周的周一日期键(与 `tzWeekStartUtc` 同一「周一为首日」口径)。 */
export function tenantWeekKey(at: Date, tzOffsetMin: number): string {
  const t = new Date(at.getTime() + tzOffsetMin * 60_000);
  const isoIdx = (t.getUTCDay() + 6) % 7; // 0=Mon … 6=Sun
  const monday = new Date(t.getTime() - isoIdx * 86_400_000);
  return `${monday.getUTCFullYear()}-${String(monday.getUTCMonth() + 1).padStart(2, '0')}-${String(monday.getUTCDate()).padStart(2, '0')}`;
}

/** 租户本地自然月键 `YYYY-MM`。 */
export function tenantMonthKey(at: Date, tzOffsetMin: number): string {
  return tenantDayKey(at, tzOffsetMin).slice(0, 7);
}
