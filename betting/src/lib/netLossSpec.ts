// 净亏口径里**两件需要单独判定的事**的纯层(无 IO、无 prisma、无 `server-only`,
// 所以下面两条都有行为断言,见 `test/netLossSpec.test.ts`)。
//
// 净亏 = (投注 − 派彩) − 同期**已领取**返水 − 同期**已发放且未作废**的活动奖金。
// 三源毛额的口径在 `providerTxnNet.ts` 与 `cashback.netLossByUser`;这里只管扣减那一半。
//
// ── 为什么返水要按「归属日」而不是「到账日」──────────────────────────────
// 返水行(`RebateSettlement`)带两个时间维度:`dateKey`(这笔返水**属于哪一天的打码**,
// 租户时区)与 `createdAt`(行被写出来的时刻)。日结与补结的行**到账最晚而归属日很早** ——
// 按到账日扣,会把上个月某天的返水扣进这个周期,而那一天的净亏早就结算过了。
// 玩家在返水明细页看到的也是归属日(`rebateDayOf`),两边必须是同一把尺子。
//
// 所以服务层查返水只许按 `dateKey IN (…)`,而那串 key 由下面这个函数从窗口算出来。

import { tenantDayKey } from './cashbackPeriods';

/**
 * 窗口 `[start, end)` 覆盖到的**租户本地日期键**(升序,首尾都含)。
 *
 * 窗口不必对齐日界:只要与某一天有交集,那一天就进来 —— 返水的 `claimedCents` 是
 * **按天累计的一格**,没有更细的时间戳,所以能做到的最细粒度就是「这一天算不算」。
 * 结算路径上的窗口本来就按租户日界切(`previousPeriodTz`),所以这条只影响
 * 活动页预估与后台概览那种「到此刻为止」的窗口:它们会把**当天整天**的已领取返水
 * 都算进去。那是预估页,宁可扣满也不要少扣(少扣 = 预估金额偏大,玩家看了会失望)。
 */
export function tenantDayKeysInWindow(start: Date, end: Date, tzOffsetMin: number): string[] {
  if (!(end.getTime() > start.getTime())) return [];
  const keys: string[] = [];
  // 从 start 所在那一天的**租户本地 00:00**(换算回 UTC 时刻)开始逐日推进。
  let cur = new Date(Date.parse(`${tenantDayKey(start, tzOffsetMin)}T00:00:00Z`) - tzOffsetMin * 60_000);
  // 逐日推进,天数由调用方的窗口封顶(现有最长是 WEEKLY 的 7 天)。**刻意不加上限闸**:
  // 窗口算错的话毛额那三条聚合用的是同一对 start/end,错的不只是扣减这一半 ——
  // 在这里单独抛一个只有扣减才看得见的错,既挡不住那件事,又多出一条内部异常。
  while (cur.getTime() < end.getTime()) {
    keys.push(tenantDayKey(cur, tzOffsetMin));
    cur = new Date(cur.getTime() + 86_400_000);
  }
  return keys;
}

/**
 * 毛净亏减去各路扣减项。
 *
 * **不夹下限** —— 夹在这里的话,后台今日输赢榜就再也看不到赢钱的玩家(那一栏靠负数
 * 区分输赢)。「净亏下限 0」是**发钱侧**的口径,由消费方各自 `> 0n` 过滤时兑现。
 *
 * 只出现在扣减项里、毛额为 0 的玩家**也要进结果**(负值):他确实拿到了钱,
 * 把他整行丢掉等于让下一个窗口再算他一次。
 */
export function netLossAfterDeductions(
  gross: ReadonlyMap<string, bigint>,
  deductions: ReadonlyArray<ReadonlyMap<string, bigint>>,
): Map<string, bigint> {
  const out = new Map(gross);
  for (const d of deductions) {
    for (const [userId, cents] of d) {
      if (cents === 0n) continue;
      out.set(userId, (out.get(userId) ?? 0n) - cents);
    }
  }
  return out;
}
