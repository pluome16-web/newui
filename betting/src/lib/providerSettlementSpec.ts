// 游戏方结算的**判定层**(纯模块:无 IO、无 `server-only`、零 prisma import)。
//
// T14,PRD `docs/prd/2026-09-05-elitehubz-production-readiness.md` §3.7 B3。
// 取数与落库在 `providerSettlementCore.ts`(它 re-export 本文件,调用方只 import 一处)。
//
// ── 为什么必须是纯的 ────────────────────────────────────────────────────────
// 这里的函数**直接决定钱数与归属**(归日、分桶、分成率折算)。
// 长在 `server-only` 的文件里等于**零单测且不报错**(纪律 ②ᶜ:手续费/限额那批就是这么
// 一条断言都没有的)—— 本仓库的 `server-only` 虽有空实现,但那是给 Node 直跑兜底的,
// 不是让判定往那边搬的理由。
//
// ── 金额 ────────────────────────────────────────────────────────────────────
// 一律 BigInt 最小单位(USD 分),禁浮点(`.claude/rules/money-and-ledger.md`)。

import { rebateDateKey, rebateDayWindowUtc } from './rebate';

// ══════════════════════════════════════════════════════════════════════════
// 归日:一把可参数化的尺子
// ══════════════════════════════════════════════════════════════════════════

/**
 * 某一家供应商的**结算日历**。所有与「这一笔算哪一天」有关的换算只出自这里 ——
 * 调用方自己拿 `Date` 切字符串的话,同一家会出现两把尺子,而差 8 小时的表现是
 * 「归属错、金额对」,没有任何报错(纪律:同一口径两处各写一遍)。
 *
 * ⚠️ `tzOffsetMin` 是**平台↔游戏方的商务时区**,与玩家属哪个租户无关 ——
 * 别把 `tenantTzOffsetMin` 传进来。
 */
export interface SettleCalendar {
  /** 日界偏移(分钟)。cryptogame = 480(UTC+8);EliteHubz = 0(GMT+0)。 */
  readonly tzOffsetMin: number;
  /** 时刻 → `YYYY-MM-DD` */
  dayKeyOf(at: Date): string;
  /** 日键 → UTC 的 [start, end) */
  dayWindowUtc(day: string): [Date, Date];
  /** `YYYY-MM-DD` ± n 天 */
  shiftDay(day: string, days: number): string;
  /** 时刻 → `YYYY-MM` */
  periodOf(at: Date): string;
}

/**
 * 造一把尺子。
 *
 * **两家都无夏令时**(UTC+8 与 GMT+0),所以 `shiftDay` 固定 86400s 一天;
 * 真要接一个有夏令时的结算时区,这里是唯一要改的地方 —— 而不是散在四个调用点上。
 */
export function settleCalendar(tzOffsetMin: number): SettleCalendar {
  const dayKeyOf = (at: Date) => rebateDateKey(at, tzOffsetMin);
  return {
    tzOffsetMin,
    dayKeyOf,
    dayWindowUtc: (day) => rebateDayWindowUtc(day, tzOffsetMin),
    shiftDay: (day, days) => dayKeyOf(new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000)),
    periodOf: (at) => dayKeyOf(at).slice(0, 7),
  };
}

// ══════════════════════════════════════════════════════════════════════════
// 跨日回滚归属(对方 cryptogame v1.4 §8.5 判据;判定本身与供应商无关,窗口由日历决定)
//
//   一笔回滚计入日单 D  ⇔  原局 settle_time ∈ [D 00:00, D+1 00:00)   ← 即 D = 该局结算日
//                        且 到达 txTime    ∈ [D−1天 00:00, D+2 00:00)  ← 上下界都要判
//   否则 → 计入**落库当月**的月单调整项(不进任何日单;不改已冻结的 D)
//
// 为什么必须这么算:对方 D 日账单在 D+2 00:00 冻结后**不会再改**。回滚来得比这晚,
// 对方只能把它挂到当月调整项里。我方若仍算回原来那天,**那天会永久对不平且修不好**。
// ══════════════════════════════════════════════════════════════════════════

/**
 * 这笔回滚是否仍计入原结算日 D。
 *
 * **边界左闭右开**:恰在 `D+2 00:00:00.000` 到达的**不入 D**;
 * 恰在 `D−1天 00:00:00.000` 到达的**入 D**。两个边界都有单测钉着。
 */
export function rollbackInDayWindow(cal: SettleCalendar, roundSettleTime: Date, landedAt: Date): boolean {
  const d = cal.dayKeyOf(roundSettleTime);
  const [lower] = cal.dayWindowUtc(cal.shiftDay(d, -1));
  const [, upper] = cal.dayWindowUtc(cal.shiftDay(d, 1)); // D+1 的右界 = D+2 00:00
  return landedAt >= lower && landedAt < upper;
}

// ══════════════════════════════════════════════════════════════════════════
// BigInt 金额工具(与供应商无关;分成率一律基点,不碰浮点)
// ══════════════════════════════════════════════════════════════════════════

/** 正数相除,HALF_UP 取整(金额全程 BigInt,不碰浮点)。 */
export function divHalfUp(n: bigint, d: bigint): bigint {
  return (n * 2n + d) / (2n * d);
}

/**
 * 金额 × 基点,HALF_UP,**保号**。
 *
 * 必须显式处理负数:某日派彩超过流水时 GGR 为负,而 `divHalfUp` 只对正数成立
 * (BigInt 除法向零截断,负数会朝反方向偏一分)。半分的方向错在单日看不出来,
 * 攒一个月正好落在「差几分钱」的对账噪声里 —— 那是最难查的一类差异。
 */
export function mulBpHalfUp(cents: bigint, bp: number): bigint {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const r = divHalfUp(abs * BigInt(bp), 10000n);
  return neg ? -r : r;
}

// ══════════════════════════════════════════════════════════════════════════
// 分桶 + 日聚合
// ══════════════════════════════════════════════════════════════════════════

export interface DailyAggregate {
  settleDate: string;
  turnoverCents: bigint; // 净有效投注 = ΣBET − ΣREFUND(对方 turnover 已扣 ROLLBACK)
  payoutCents: bigint;
  ggrCents: bigint;
  betCount: number;
  playerCount: number;
  orphanRefundCents: bigint;
  orphanRefundCount: number;
  unattributedCents: bigint;
  unattributedCount: number;
  /** 超窗回滚:原局属本日、到达太晚,已归入落库当月的月单调整项。**不进上面任何一项**。 */
  lateRollbackCents: bigint;
  lateRollbackCount: number;
  byGame: Record<string, { turnoverCents: string; payoutCents: string; ggrCents: string }>;
  /** 分租户四桶(成本分摊)。与上面的总额出自**同一次遍历**,各租户之和 = 总额是结构性成立的。 */
  byTenant: { tenants: TenantDayRow[] };
}

/** 落进 `ProviderDailyStatement.byTenant` 的一行。金额一律字符串(BigInt 不能进 Json)。 */
export interface TenantDayRow {
  tenantId: string;
  /** **当时的**租户名/标识(凭据要显示当时的名字,不是改名后的)。 */
  name: string;
  slug: string;
  turnoverCents: string;
  payoutCents: string;
  ggrCents: string;
  betCount: number;
  orphanRefundCents: string;
  unattributedCents: string;
  lateRollbackCents: string;
}

/** `bucketDayRows` 的入参行(只要它用到的字段 —— 便于单测直接构造)。 */
export interface DayRow {
  type: string;
  amount: bigint;
  gameCode: string | null;
  userId: string;
  tenantId: string;
  txRef: string;
  roundSettleTime: Date | null;
  createdAt: Date;
}

/** 每租户在某一日的四桶明细。金额一律 BigInt,序列化进 `byTenant` 时才转字符串。 */
export interface TenantDayBucket {
  turnoverCents: bigint;
  payoutCents: bigint;
  betCount: number;
  orphanRefundCents: bigint;
  unattributedCents: bigint;
  lateRollbackCents: bigint;
}

export interface BucketDayOpts {
  windowStart: Date;
  windowEnd: Date;
  /** 孤儿退款行的 `txRef` 前缀(各家自定;cryptogame 是 `orphan:`)。 */
  orphanPrefix: string;
  /**
   * 「这笔回滚还算不算原结算日」。**必填,没有默认值** —— 默认值会让新接的那一家
   * 悄悄用上另一家的日界(本文件存在的全部理由)。
   */
  rollbackInDay: (roundSettleTime: Date, landedAt: Date) => boolean;
}

/**
 * **一日四桶的分流判定(纯函数,无 IO —— 可直接喂行进去跑)。**
 *
 * ── 为什么四桶必须在同一次遍历里分 ─────────────────────────────────────────
 * 2026-08-06 成本分摊批之前,这里是**三条独立查询**:主查询按 `roundSettleTime` 取窗内行,
 * 孤儿与未归日各用一条 `aggregate` 按 `createdAt` 取。那样写的话,「各租户之和 = 当日总额」
 * 只对主查询那一桶成立,另外两桶得靠断言维持 —— 而本项目在 banner 尺寸、返水周期键、
 * 撞单号判定上已经栽过三次「同一口径两处各写一遍」。
 * 并成一次遍历之后,**这条不变量是结构性成立的**:同一批行、同一条分流规则,不可能漂开。
 *
 * ── 调用方的查询必须是两个窗口的并集 ────────────────────────────────────────
 * `roundSettleTime ∈ [start,end)` **OR** `createdAt ∈ [start,end)`。
 * 这会**多取到**一类行:归日在别天、却恰好在本窗口落库的**正常行**。
 * 它们必须被丢掉(旧的三条查询本来就取不到它们)—— 见下方 `else` 分支,
 * **这正是并查询最容易错的地方**,单测专门钉了一条。
 *
 * ── 四桶的归窗依据不同,别混 ────────────────────────────────────────────────
 * • 正常 / 超窗回滚 → 按 `roundSettleTime`(原局结算时刻,双方共同的归日基准)
 * • 孤儿退款 / 未归日 → 按 `createdAt`(它们本就没有可用的归日)
 *
 * **孤儿退款必须在最前面判**(位置承重):它 `type='REFUND'` 且 `roundSettleTime`
 * 为 NULL —— 判晚了会先被 `turnover = ΣBET − ΣREFUND` 扣小净流水,再掉进未归日桶被数第二遍。
 *
 * ⚠️ 只有**下发了归日基准**的供应商才用得上这一族(cryptogame 的 `roundSettleTime`)。
 * 归日由对方结算日决定的那一家(EliteHubz)走勾对层的 `resolveDay`,不走这里 ——
 * 硬喂进来的话每一行都会掉进「未归日」桶,而那看起来像「这一天没有交易」。
 */
export function bucketDayRows(rows: DayRow[], opts: BucketDayOpts) {
  const { windowStart: start, windowEnd: end, orphanPrefix, rollbackInDay } = opts;
  const inWindow = (d: Date | null) => d != null && d >= start && d < end;

  let turnover = 0n, payout = 0n, lateRollbackCents = 0n;
  let betCount = 0, lateRollbackCount = 0;
  let orphanRefundCents = 0n, orphanRefundCount = 0;
  let unattributedCents = 0n, unattributedCount = 0;
  const players = new Set<string>();
  const byGame = new Map<string, { t: bigint; p: bigint }>();
  const byTenant = new Map<string, TenantDayBucket>();

  const bumpGame = (game: string, t: bigint, p: bigint) => {
    const g = byGame.get(game) ?? { t: 0n, p: 0n };
    g.t += t; g.p += p; byGame.set(game, g);
  };
  const ten = (tenantId: string): TenantDayBucket => {
    let t = byTenant.get(tenantId);
    if (!t) {
      t = { turnoverCents: 0n, payoutCents: 0n, betCount: 0,
        orphanRefundCents: 0n, unattributedCents: 0n, lateRollbackCents: 0n };
      byTenant.set(tenantId, t);
    }
    return t;
  };

  for (const r of rows) {
    const isOrphan = r.txRef.startsWith(orphanPrefix);

    // ① 孤儿退款 —— 最先判(位置承重,见上方注释)。按落库时间归窗。
    if (isOrphan) {
      if (inWindow(r.createdAt)) {
        orphanRefundCents += r.amount; orphanRefundCount++;
        ten(r.tenantId).orphanRefundCents += r.amount;
      }
      continue;
    }

    // ② 未归日 —— 非孤儿但没有归日基准(本列上线前的历史行 / 对方漏发字段)。
    //    **绝不静默排除**:单独计数计金额,报表并列展示。按落库时间归窗。
    if (r.roundSettleTime == null) {
      if (inWindow(r.createdAt)) {
        unattributedCents += r.amount; unattributedCount++;
        ten(r.tenantId).unattributedCents += r.amount;
      }
      continue;
    }

    // ③ 归日不在本窗 → **丢掉**。并查询会多取到「别天的正常行恰好在本窗落库」,
    //    旧的三条查询取不到它们,不丢就是凭空多算(单测钉住)。
    if (!inWindow(r.roundSettleTime)) continue;

    const game = r.gameCode ?? '(未知)';

    // ④ 超窗回滚:在计入任何桶**之前**分流出去。
    //    位置同样承重:放到 `players.add` 之后的话,只有一笔超窗回滚的玩家会被算成"当日活跃",
    //    而这一天的账里根本没有他 —— 与对方的活跃数永久差一个人。
    if (r.type === 'REFUND' && !rollbackInDay(r.roundSettleTime, r.createdAt)) {
      lateRollbackCents += r.amount; lateRollbackCount++;
      ten(r.tenantId).lateRollbackCents += r.amount;
      continue;
    }

    players.add(r.userId);
    const t = ten(r.tenantId);
    if (r.type === 'BET') {
      turnover += r.amount; betCount++; bumpGame(game, r.amount, 0n);
      t.turnoverCents += r.amount; t.betCount++;
    } else if (r.type === 'WIN') {
      payout += r.amount; bumpGame(game, 0n, r.amount);
      t.payoutCents += r.amount;
    } else if (r.type === 'REFUND') {
      turnover -= r.amount; bumpGame(game, -r.amount, 0n);
      t.turnoverCents -= r.amount;
    }
  }

  return {
    turnoverCents: turnover,
    payoutCents: payout,
    ggrCents: turnover - payout,
    betCount,
    playerCount: players.size,
    orphanRefundCents, orphanRefundCount,
    unattributedCents, unattributedCount,
    lateRollbackCents, lateRollbackCount,
    byGame: Object.fromEntries(
      [...byGame].map(([g, v]) => [g, {
        turnoverCents: v.t.toString(), payoutCents: v.p.toString(), ggrCents: (v.t - v.p).toString(),
      }]),
    ),
    byTenant,
  };
}

/**
 * 回看窗口里**应已有对账单**的那些日子,从最近的一天往回排。
 *
 * 只回看**已经结束**的日子(从昨天起):当天还没过完,对方也不会给
 * (cryptogame 对未来日直接返 1008)。**纯函数** —— 单测直接喂 `now` 跑。
 *
 * ⚠️ 「回看几天」是**每家各自的口径**,不给默认值:cryptogame 是 7 天(对方 D+2 定版,
 * 留足重拉余量),EliteHubz 是 3 天(在途局自愈链的最短长度,见 `elitehubzReconcile`)。
 * 给一个默认值的话,新接的那一家会静默用上另一家的窗口,而表现只是「有些天没被核到」。
 */
export function recentSettleDays(cal: SettleCalendar, now: Date, lookbackDays: number): string[] {
  const today = cal.dayKeyOf(now);
  const days: string[] = [];
  for (let i = 1; i <= lookbackDays; i++) days.push(cal.shiftDay(today, -i));
  return days;
}

/**
 * 已过「对方定版时点」却仍未冻结的日子。**纯函数**,便于边界单测。
 *
 * `graceDays` = 对方承诺在 D 之后第几天定版(cryptogame = 2,即 D+2 00:05)。
 * 各家不同,所以是入参 —— 写死 2 的话,承诺 D+1 定版的那一家会晚一天才报,
 * 而那一天正是它该被催的那一天。
 */
export function overdueUnfrozenDays(
  cal: SettleCalendar,
  rows: { settleDate: string; frozen: boolean; pulledAt: Date | null }[],
  now: Date,
  graceDays: number,
): string[] {
  // D 在 D+graceDays 定版 ⇒ 到了今天 T,凡 settleDate <= T-graceDays 的都该冻结了。
  const cutoff = cal.shiftDay(cal.dayKeyOf(now), -graceDays);
  return rows
    .filter((r) => r.settleDate <= cutoff && r.pulledAt && !r.frozen)
    .map((r) => r.settleDate)
    .sort();
}

// ══════════════════════════════════════════════════════════════════════════
// 分成率
// ══════════════════════════════════════════════════════════════════════════

/**
 * 后台那格填的分成率 → 基点。**认不出来一律 `null`,绝不回落成某个默认值。**
 *
 * `null` 的含义是「还不知道费率」,页面据此**只显示 GGR、不算应付**(PRD §3.7 B3:
 * 对方问题 29 未答)。回落成 0 或 15% 的后果都是页面上出现一个**看起来像真数的应付额** ——
 * 而这个数会被拿去打款。空着比猜错便宜得多。
 *
 * 取值范围 0–10000(0% – 100%)。0 是合法值(对方不分成),与「没配」不是一回事。
 */
export function revShareBpOf(raw: unknown): number | null {
  const s = typeof raw === 'string' ? raw.trim() : typeof raw === 'number' ? String(raw) : '';
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isInteger(n) || n < 0 || n > 10000) return null;
  return n;
}

/**
 * GGR × 分成率 → 该付给游戏方多少。**费率未配时返回 `null`**(见 `revShareBpOf`)。
 *
 * GGR 为负(玩家赢多了)时返回负数 —— 保号由 `mulBpHalfUp` 负责,
 * 这里不夹到 0:一个月里某天为负是常态,夹掉会让月度合计凭空变大。
 */
export function payableOfGgr(ggrCents: bigint, bp: number | null): bigint | null {
  if (bp === null) return null;
  return mulBpHalfUp(ggrCents, bp);
}

// ══════════════════════════════════════════════════════════════════════════
// 陈年未对上(裁决 D-38)
// ══════════════════════════════════════════════════════════════════════════

/**
 * 一个结算日**是否已经滑出勾对的回看窗口**。
 *
 * 为什么要这一档:「我方有对方没有」在**窗口内是常态** —— 拉的时候对方还没结清那一局,
 * 等它结清、进了后天那一轮拉取,再对一次昨天就自愈了(见 `elitehubzReconcile` 文件头)。
 * 所以窗口内的这类局**不上告警面**,报了会天天黄着。
 *
 * 但窗口一过,那一天**再也不会被重对**,它就不可能是「在途」了 —— 那是我方账上有真金、
 * 对方不认这一局,属于要去找对方的争议项。**不能悄悄沉底**:没有人会去翻三天前的 raw JSON。
 *
 * 判据只有一处:勾对覆盖的最早那天 = `昨天 − (回看天数 − 1)`;严格早于它 = 陈年。
 * 各处自己拿日期减一遍的话,页面上那一档和真正被重对的天数会差一天,
 * 而两边代码单看都对(这一条两个方向各有一条断言:窗口内的**不许**出现在这一档)。
 */
export function isStaleUnmatchedDay(cal: SettleCalendar, day: string, now: Date, lookbackDays: number): boolean {
  const yesterday = cal.shiftDay(cal.dayKeyOf(now), -1);
  const oldestCovered = cal.shiftDay(yesterday, -(lookbackDays - 1));
  return day < oldestCovered;
}

// ══════════════════════════════════════════════════════════════════════════
// 结算页的供应商清单
// ══════════════════════════════════════════════════════════════════════════

/**
 * 结算页可选的供应商。**页面上的选择器由它派生,页面不许自己写死两个名字。**
 *
 * `settleTz` 与 `hasMonthly` 跟着一起放这里,是因为它们**必须显示给运营看**:
 * 两家的结算日界不同(UTC+8 / GMT+0),不写出来运营必然拿两边的「某月 GGR」互相比对,
 * 而它们口径不同、每个都对(与「三个都叫租户 GGR」是同一条教训)。
 * `hasMonthly=false` 的那一家**显示一句话,不显示 0** —— 见 `EH_NO_MONTHLY_REASON`。
 *
 * ⚠️ **本文件是纯层,客户端组件直接 import 它**(`clientBundleSafety` 守着整条闭包)。
 */
export const SETTLEMENT_PROVIDERS = [
  { key: 'cryptogame', label: 'CryptoGame', settleTz: 'UTC+8', hasMonthly: true },
  { key: 'elitehubz', label: 'EliteHubz', settleTz: 'GMT+0', hasMonthly: false },
] as const;

export type SettlementProviderKey = (typeof SETTLEMENT_PROVIDERS)[number]['key'];

/** 认不出来的供应商键 → 回落 cryptogame(而不是抛错:地址栏里手敲一个词不该 500)。 */
export function settlementProviderOf(raw: string | null | undefined): SettlementProviderKey {
  return SETTLEMENT_PROVIDERS.some((p) => p.key === raw) ? (raw as SettlementProviderKey) : 'cryptogame';
}
