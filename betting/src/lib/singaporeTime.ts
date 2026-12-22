// 活动时刻的**新加坡时间**显示(X15 · D-712 §7 Q11 8②A)。纯函数、无 IO、无 `server-only` ——
// 玩家页客户端组件与服务端都能直接引;单测在 `test/promoSgDate.test.ts`、`test/v2Offers.test.ts`。
//
// 口径(PO D-673 ⑤):活动倒计时与结束时刻按**新加坡时区(UTC+8)**显示;判定按绝对时刻,时区只影响显示。
// 旧活动页 `/promotions` 与 /v2 优惠页都从这里取,两页同一条活动的日期才对得上 —— 各写一份的形态是
// 一页按 UTC 切日、一页按新加坡切日,结束时刻落在新加坡 0–8 点时两页差一天(closing-diff-P4 #5)。
//
// 与 `siteTime.ts` 的关系:那一层按**租户配的时区**翻译(ADR-42);活动时刻这一类 PO 定了固定按新加坡,
// 所以单独一份、不吃租户偏移。只做纯算术(偏移后取 UTC 各分量),不碰任何「本地时区」API ——
// 服务端进程、玩家浏览器各在什么时区都不影响结果。

/** 新加坡相对 UTC 的偏移(分钟,东正西负)。新加坡无夏令时,固定值。 */
export const SG_TZ_OFFSET_MIN = 480;

const pad2 = (n: number) => String(n).padStart(2, '0');

/** 「2026/04/23 23:59」—— 一个时刻在新加坡时区的日期与时分。 */
export function sgDateTime(at: Date): string {
  const s = new Date(at.getTime() + SG_TZ_OFFSET_MIN * 60_000);
  return `${s.getUTCFullYear()}/${pad2(s.getUTCMonth() + 1)}/${pad2(s.getUTCDate())} ${pad2(s.getUTCHours())}:${pad2(s.getUTCMinutes())}`;
}

/** 「2026/04/23」—— 一个时刻在新加坡时区落在哪一天(`sgDateTime` 的日期那一半,切日口径同一份)。 */
export function sgDay(at: Date): string {
  return sgDateTime(at).slice(0, 10);
}

/**
 * 活动**截止**拿去显示的那个时刻 = 结束时刻减 1 毫秒(X21 · PRD `2026-12-22-promo-window-tenant-days.md` §3.4)。
 *
 * 积木台按租户时区存「结束日**次日** 00:00」(排他上界,`promoWindowDays.windowFromDays`),直接切日会显示成第二天;
 * 减 1ms 落回运营选的那天 23:59:59.999 —— +8 租户显示「截止 12/31」「至 12/31 23:59」。旧草稿的「当天 23:59:59.999」
 * 减 1ms 仍在同一天、同一分钟,显示不变。**只在这里减一次**:旧活动页 `/promotions` 与 /v2 优惠页都调它,
 * 不各写一句(两页各写一份的形态就是 closing-diff-P4 #5 那种「两页差一天」)。判定与倒计时仍按原始结束时刻。
 */
export function sgEndShownAt(endsAt: Date): Date {
  return new Date(endsAt.getTime() - 1);
}
