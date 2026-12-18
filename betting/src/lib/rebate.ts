import type { RebateConfig } from './gamePlane';
import { boostedRateBps } from './promoBoostSpec';

// Pure rebate math (打码返水). The DB-coupled accrual (realtime per-bet + daily
// scheduler settle + group resolution + RebateSettlement writes + ledger) is wired
// in P2-3; this module is the testable rate/compute/cap core. See PRD §3.3.

// Rebate rate (bps) for a bet/day.
//   matrix : rate = matrix[VIP等级]  (与当日打码无关)
//   tiered : rate = 当日该分组打码达到的最高档 bps (全额按档,非分段)
// ── 活动加成只加在**这一个函数里面**(批 4b,PRD §3.3)────────────────────
// 这个函数有 5 个调用点,其中一个是**玩家页**(「我的返水比例」)。在计提点各乘一次的形态是:
// 计提按加成算、玩家页按原价显示 —— 玩家看到 0.5%、到账 0.75%,而两处代码单看都对。
// 本仓库为同型缺陷付过多次代价(美元符号五种写法、风控标签两份表),判据一律是
// **同一个数只能有一处算法**。
//
// `boostBps` 省略 = 没有加成,与加它之前逐字节等价。后台的**价目表**那几个调用点
// (`venueOverviewSpec`)刻意不传:它们渲染的是配置本身的档位,与某个玩家无关。
export function rebateRateBps(cfg: RebateConfig, level: number, dailyGroupTurnoverCents: bigint, boostBps = 0): number {
  const base = baseRateBps(cfg, level, dailyGroupTurnoverCents);
  // 合成口径单源 `promoBoostSpec.boostedRateBps`(向下取整,与 `computeRebate` 同一条)。
  return boostedRateBps(base, boostBps);
}

function baseRateBps(cfg: RebateConfig, level: number, dailyGroupTurnoverCents: bigint): number {
  if (cfg.pricing === 'tiered') {
    let bps = 0;
    for (const t of [...(cfg.tiers ?? [])].sort((a, b) => a.minCents - b.minCents)) {
      if (dailyGroupTurnoverCents >= BigInt(t.minCents)) bps = t.bps;
    }
    return bps;
  }
  return cfg.matrix?.[String(level)] ?? 0;
}

// Rebate for a turnover slice at a rate (BigInt floor).
export function computeRebate(turnoverCents: bigint, rateBps: number): bigint {
  if (turnoverCents <= 0n || rateBps <= 0) return 0n;
  return (turnoverCents * BigInt(rateBps)) / 10000n;
}

// Apply the per-user daily cap: clamp `newRebate` so the day's total rebate
// (alreadyToday + granted) never exceeds capCents. capCents <= 0 = no cap.
//截断不顺延:超出部分作废。
export function applyDailyCap(newRebate: bigint, alreadyTodayCents: bigint, capCents: bigint): bigint {
  if (newRebate <= 0n) return 0n;
  if (capCents <= 0n) return newRebate;
  const room = capCents - alreadyTodayCents;
  if (room <= 0n) return 0n;
  return newRebate < room ? newRebate : room;
}

// Tenant-timezone calendar day key "YYYY-MM-DD" for a UTC instant. offsetMin =
// tenant tz offset in minutes (default +480 = UTC+8). Pure; used for the daily
// dateKey (rebate accumulator row + daily settle window).
export function rebateDateKey(now: Date, offsetMin: number): string {
  const shifted = new Date(now.getTime() + offsetMin * 60_000);
  return shifted.toISOString().slice(0, 10);
}

// The dateKey one calendar day before (for "settle yesterday").
export function rebatePrevDateKey(dateKey: string): string {
  return new Date(Date.parse(dateKey + 'T00:00:00Z') - 86_400_000).toISOString().slice(0, 10);
}

// UTC [start, end) instants of a tenant-tz calendar day, for querying bets by
// createdAt. "2026-07-12 00:00 UTC+8" = parse(...Z) − offset.
export function rebateDayWindowUtc(dateKey: string, offsetMin: number): [Date, Date] {
  const start = new Date(Date.parse(dateKey + 'T00:00:00Z') - offsetMin * 60_000);
  return [start, new Date(start.getTime() + 86_400_000)];
}
