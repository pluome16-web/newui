// /v2 个人中心(P4)的展示口径 —— 纯函数、无 IO、无 server-only(服务端页面调,单测直接跑)。

import { tzWindowStartUtc } from '@/lib/reportWindow';
import { formatUsdCents } from '@/lib/money';
import type { RewardColumn, RewardColumnTotals } from '@/lib/playerRewardColumnsSpec';

/** 一个时刻在给定时区偏移下的日期键 `YYYY-MM-DD`(纯算术,不碰本地时区 API;同 `statsDateKey` / `rebateDateKey` 的算法)。 */
function dayKey(at: Date, offsetMin: number): string {
  return new Date(at.getTime() + offsetMin * 60_000).toISOString().slice(0, 10);
}

/**
 * 「加入第 N 天」(PO D-673 ⑤):按**租户时区**(`tenantTzOffsetMin(tenant)`)切日,注册当天算第 1 天。
 * 取的是两个日期键之间差几个自然日 + 1,不是「过了几个 24 小时」—— 晚上 23 点注册的人,第二天早上就是第 2 天。
 */
export function v2JoinDay(createdAt: Date, now: Date, offsetMin: number): number {
  const a = Date.parse(`${dayKey(createdAt, offsetMin)}T00:00:00Z`);
  const b = Date.parse(`${dayKey(now, offsetMin)}T00:00:00Z`);
  return Math.max(1, Math.round((b - a) / 86_400_000) + 1);
}

/** 设计稿那句「加入W国际的第88天」,站名换成租户自己的站名(`tenantBrandName`,旧站根布局同一取法)。 */
export function v2JoinNote(brandName: string, day: number): string {
  return `加入${brandName}的第${day}天`;
}

/** VIP 卡要的几样(服务端从 `vipCenterView` 取,VIP 中心同一口径)。VIP 没开 → 整块不画(null)。 */
export type V2MeVip = {
  current: string;
  /** 下一级的名字;已是最高级 = null。 */
  next: string | null;
  /** 进度条百分比 0–100(旧 VIP 中心 `VipCenter.tsx` 同一算法,单测对拍)。 */
  percent: number;
  /** 「距离 VIP3 仅差 300 经验值」拆三段(设计稿三个 span);最高级时只有 `text`。 */
  line: { before: string; value: string; after: string } | { text: string };
};

/**
 * VIP 卡的数。入参都来自 `vipCenterView`(等级、经验、各档门槛、到下一级还差多少);这里**不另算口径**,
 * 只把旧 VIP 中心页面里那几行展示算法搬过来:进度 = (经验 − 本级门槛) / (下一级门槛 − 本级门槛),夹在 0–100;
 * 经验值显示走 `xpDisplay`(调用方传进来,保证与 VIP 中心同一个函数)。
 */
export function v2MeVip(a: {
  level: number;
  xpCents: bigint;
  currentThresholdCents: bigint;
  nextTier: { level: number; xpThresholdCents: bigint } | null;
  toNextXpCents: bigint | null;
  xpDisplay: (cents: bigint) => string;
}): V2MeVip {
  const cur = Number(a.xpCents);
  const base = Number(a.currentThresholdCents);
  const nextThr = a.nextTier ? Number(a.nextTier.xpThresholdCents) : null;
  const span = nextThr !== null ? Math.max(1, nextThr - base) : 1;
  const percent = nextThr !== null ? Math.min(100, Math.max(0, ((cur - base) / span) * 100)) : 100;
  const next = a.nextTier ? `VIP${a.nextTier.level}` : null;
  return {
    current: `VIP${a.level}`,
    next,
    percent,
    line: a.nextTier && a.toNextXpCents !== null
      ? { before: `距离 ${next} 仅差`, value: ` ${a.xpDisplay(a.toNextXpCents)} `, after: '经验值' }
      : { text: '已达最高等级' },
  };
}

/** 数据概览三个周期(设计稿按钮文字原样)。 */
export const V2_ME_PERIODS = ['今日', '近3天', '近7天'] as const;

export type V2MePeriod = (typeof V2_ME_PERIODS)[number];

/** 三个周期的「实际盈亏」(最小单位整数串;`null` = 该周期取数失败,页面显示「—」)。 */
export type V2MeProfit = Readonly<Record<V2MePeriod, string | null>>;

/** 每个周期**含今天**共几个租户自然日(D-680:今日 = 1、近 3 天 = 3、近 7 天 = 7)。 */
export const V2_ME_PERIOD_DAYS: Readonly<Record<V2MePeriod, number>> = { 今日: 1, 近3天: 3, 近7天: 7 };

/**
 * 数据概览一个周期的时间窗(D-680,指挥官裁定 B):左界 = **租户时区**里「含今天往回数 N 个自然日」那天的 0 点,
 * 右界 = 此刻。切日走报表纯层同一把尺子 `tzWindowStartUtc`(`src/lib/reportWindow.ts`),不另写一份。
 * 喂给 `memberMoneyTotals(tenant, userId, window)`;它的 `netCents`(派彩 − 投注,玩家视角)就是「实际盈亏」。
 */
export function v2MePeriodWindow(period: V2MePeriod, now: Date, offsetMin: number): { gte: Date; lt: Date } {
  return { gte: tzWindowStartUtc(now, V2_ME_PERIOD_DAYS[period], offsetMin), lt: now };
}

/**
 * 「实际盈亏」的显示:金额走 `money.ts`(`formatUsdCents`,负数它自己给 `-$…`),正数前面补 `+`,零不带号。
 * 设计稿演示值是「+128.00」(带号、不带 `$`);`$` 前缀是玩家端金额统一口径(`usdDisplayGuard`)。
 */
export function v2SignedUsdCents(cents: string): string {
  let n: bigint;
  try { n = BigInt(cents); } catch { return cents; }
  return n > 0n ? `+${formatUsdCents(n)}` : formatUsdCents(n);
}

/**
 * 数据概览后两列「返水返佣」「彩金优惠」三个周期的数(PRD `2026-12-21-v2-me-two-columns`;D-712 / D-715):
 * 最小单位整数串;`null` = 取数失败,该格显示「—」(不编数、不显示 0)。口径在 `src/lib/playerRewardColumnsSpec.ts`,
 * 服务端读函数 `playerRewardCredits` 一次取齐两列三期。
 */
export type V2MeRewards = Readonly<Record<RewardColumn, V2MeProfit>>;

/** 取数失败(或调用方没给):两列六格全是「—」。 */
export const V2_ME_REWARDS_FAILED: V2MeRewards = {
  rebates: { 今日: null, 近3天: null, 近7天: null },
  promos: { 今日: null, 近3天: null, 近7天: null },
};

/** 读函数的结果(BigInt)→ 传给浏览器的整数串(BigInt 过不了服务端组件到客户端组件的边界)。 */
export function v2MeRewards(t: RewardColumnTotals<V2MePeriod>): V2MeRewards {
  const col = (c: RewardColumn) => Object.fromEntries(V2_ME_PERIODS.map((p) => [p, t[c][p].toString()])) as Record<V2MePeriod, string>;
  return { rebates: col('rebates'), promos: col('promos') };
}

/**
 * 两列的显示:金额走 `money.ts`(`formatUsdCents`),**不加正号**(PRD §3.6:设计稿演示值不带号;这两列正常 ≥ 0,
 * 与「实际盈亏」的 `+$` 刻意不同)。零 = 「$0.00」;「—」只表示取数失败,由调用方按 `null` 给。
 */
export function v2UsdCents(cents: string): string {
  let n: bigint;
  try { n = BigInt(cents); } catch { return cents; }
  return formatUsdCents(n);
}
