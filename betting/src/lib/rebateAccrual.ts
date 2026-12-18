import 'server-only';
import { Prisma } from '@prisma/client';
import type { Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { tenantTzOffsetMin } from './tenant';
import { pushVoidDeductByBetDay } from './pushVoidRead';
import { rebateRateBps, computeRebate, applyDailyCap, rebateDateKey, rebatePrevDateKey, rebateDayWindowUtc } from './rebate';
import { activeBoostOf, consumeBoostInTx } from './promoBoost';
import { gameCodeFor } from './lottery';
import { AnalyticsEvents } from './analyticsEvents';
import { failureNoter, failureSummary, type FailureNoter, type SweepFailures } from './sweepFailures';
import { rebateReverseDelta, netTurnoverCents } from './roundReversalSpec';
import { effectiveTurnoverOf } from './turnoverCoef';
import { venueOfGame } from './venues';
import { DomainError } from './domainError';
import { offSpansOf, openSegments, backfillDateKeys, type SwitchKey } from './switchOffSpec';
import {
  rebateBlockOf, rebateEnabledOf, venueRateConfig, isRebateExcluded, dailyCapCentsFor,
  type RebateBlock, type VenueRateConfig,
} from './rebateVenueSpec';

// ── 分桶键 = **场馆 key**(2026-09-07 战役 T04,PRD §3.3)────────────────────────
// 改之前是「哪一层定的价」(逐游戏码 / 厂商 key / 一级 key / `'default'`)。
// 新模型先把游戏归到**恰好一行**场馆,再由场馆定价,所以桶就是场馆 —— 运营在返水规则页
// 上看到的一行,和玩家返水明细里的一行,和这里的一个桶,是同一个东西。
//
// **`rt:` / `dy:` 两个前缀保留**(PRD §0),它们与场馆无关:同一场馆若曾配实时、后改日结,
// 同一天同一用户的实时行与日结行会撞 `(tenant,user,dateKey,groupKey)` 唯一键,
// 实时那行会把日结那行盖掉、那一组的日结返水静默消失。日封顶跨前缀合计,所以命名空间
// 不影响封顶账。`groupName` 存场馆的展示名快照(历史行靠它照常显示,不回填)。
//
// ⚠️ **`rtKey` 原来有个 `?? 'default'` 兜底,已经去掉。** 新模型没有默认行:
// 归不到场馆的注**不该计提**,把它兜进一个叫 `default` 的桶等于把默认层换个名字建回来,
// 而那正是这次要拆掉的东西。归不到场馆的判定在 `venueSpec.venueOf`(返回 null)。
const rtKey = (venueKey: string) => `rt:${venueKey}`;

/** 开关关闭记录格式损坏(PRD `2026-09-17-switch-off-no-backfill` §3.4)。抛出 = 这个租户这一轮不结、服务状况页亮黄灯。 */
export class SwitchOffLogError extends DomainError {}

/** 某个开关的关闭区间;记录损坏直接抛 —— **不许猜**,猜「一直开着」会补发,猜「一直关着」会让页面说 0。 */
export function offSpansOrThrow(tenant: Tenant, key: SwitchKey) {
  const parsed = offSpansOf(tenant.config, key);
  if (!parsed.ok) throw new SwitchOffLogError(`开关关闭记录损坏(${parsed.reason}),租户 ${tenant.id} 本轮不结算`);
  return parsed.spans;
}
const dyKey = (venueKey: string) => `dy:${venueKey}`;

// Realtime rebate accrual — post-commit best-effort, NEVER blocks the bet. Only for
// games whose resolved group is mode='realtime' (daily-mode groups → scheduler job).
// 领取制(PRD 2026-07-13):计提**不触账本**,只累加 RebateSettlement.rebateCents(可领取
// = rebateCents - claimedCents,玩家在返水中心手动领取时才 postJournal,见 rebateClaim.ts)。
// The per-user daily cap is enforced ATOMICALLY across groups: a per-(user,day) advisory
// lock serializes the read-cap→grant→increment so concurrent bets (autoplay/turbo/
// multi-tab) can't overshoot — the lock is taken inside this best-effort tx and never
// blocks the bet. rebate.settled 事件在事务内 emit(明细唯一数据源,须与计提原子一致)。
export async function accrueRealtimeRebate(args: {
  tenant: Tenant; userId: string; gameCode: string; kind: 'inhouse' | 'provider'; betCents: bigint;
  /** **幂等锚(必填,#160)**:业务事实键 —— round:{roundId} | pp:{txRef} | lottery:{drawId}:{userId}:{play}。
   *  必须是**事实级**唯一(PP 同一 roundRef 合法多笔,故用 txRef 而非 roundRef —— 审计 A2);
   *  且在直调与 dispatch 两条路径可推导出**同一个值**(#164 的事件 payload 必须带齐推导字段)。
   *  重复锚 = 已计提过,整个调用静默 no-op —— 这正是阶段 1 至少一次投递所需的语义。 */
  anchor: string;
  /** **权威业务时间**(§3.3b⑤ / P7)。决定 `dateKey` —— 即这笔返水记进**哪一天**、
   *  吃哪一天的日封顶。直调路径传下注时刻;dispatch 路径传 `event.occurredAt`。
   *  用 `new Date()` 的后果:补漏出来的昨日事件会记进今天、并吃掉今天的封顶额度。 */
  asOf?: Date;
}): Promise<void> {
  const { tenant, userId, gameCode, anchor } = args;
  // ── 返水开关(PRD D-1,战役 T04)──────────────────────────────────────────
  // 闸从 `vipEnabled` 换成 `rebateEnabledOf`:**VIP 总开关关掉不再连带停返水**。
  // 未配 = 开,存量租户零回填。关闭的语义只有「停止新计提」——已计提的照常显示与领取
  // (`api/vip/rebate/claim` 早就是这个语义)。
  // 等级仍取 `User.vipLevel`:VIP 关着时那个值不再变动,所以矩阵取的是**冻结等级**那一列。
  if (!rebateEnabledOf(tenant.config) || args.betCents <= 0n) return;
  const block = rebateBlockOf(tenant.config);

  // 顺序按 PRD §3.3:**系数 → 返水排除名单 → 场馆费率 → 日封顶**。
  // 排除名单排在系数之后、场馆之前:它的语义是「算流水、但不参与返水」,所以这一注
  // 整个不进返水这条链 —— 不建计提行、不记 turnoverCents。只把费率按 0 算是不够的,
  // 阶梯模式下它的流水会把玩家顶进更高一档,一款"不返水"的游戏反而抬高了别的游戏的返水。
  if (isRebateExcluded(block, gameCode)) return;

  // ── 有效投注 = 原始注额 × 逐游戏系数(PRD §3.1,战役 T03)────────────────────
  // 「算不算流水」只定一次,返水 / 打码 / 成长三方共读同一个系数(打码 T09、成长 T12 已接完)。
  // 顺序按 PRD §3.3:**系数 → 返水排除名单 → 场馆费率 → 日封顶**,本轮只有第一步。
  //
  // **从这一行往下,`betCents` 就是有效投注**,费率、`turnoverCents`、锚行全用它:
  // 只乘进费率、而把原始注额记进 `turnoverCents` 的话,玩家侧「今日已打」与阶梯门槛
  // 会按打折前的数走,而返水按打折后发 —— 两个数并排放在同一页上互相矛盾,
  // 且冲正按 `turnoverCents` 等比减,减的也是错的那个基数。
  //
  // **系数不回溯**(PRD §4):已计提的行不重算 —— 幂等锚在下面拦着重放,
  // 改系数不会让昨天的注按新系数重来一遍。
  //
  // **按场馆分桶**(战役 T04)。归不到场馆 = 未归属 → **不计提**(fail-closed,
  // 与打码 0% 同向);没有默认行,不许把它兜进一个叫 `default` 的桶。
  // 未归属正常情况下只由「运营禁用了某一行」产生,后台生效值总览会把它标红。
  //
  // ⚠️ **2026-09-09(T02)把这一段提到了系数之前**:系数改按**场馆行价**取值,
  // 所以先要知道归哪一行。那一次解析本来就要做,顺序反过来不多查一遍。
  const venue = await venueOfGame(tenant.id, gameCode, args.kind);
  if (!venue) return;
  // 传 `venue.key`(而不是 `venue ? venue.key : null`):上面那句已经把未归属**整条**挡在
  // 外面了 —— 返水侧的 fail-closed 比系数侧的「按 0 算」更彻底(连计提行都不建),
  // 所以 `null` 那一档在这里到不了。**这不是把三态压成一态** ——
  // 三态在 `coefBpsOf` 里各占一个分支,别的落点(经验那 8 处)照样走得到。
  const betCents = effectiveTurnoverOf(tenant.config, gameCode, args.betCents, { venueKey: venue.key });
  // 这一行还没进价目表 → 不计提(见 `venueRateConfig`:那**不是**费率兜底)。
  const cfg = venueRateConfig(block, venue.key);
  if (!cfg || cfg.mode !== 'realtime') return; // daily handled by the scheduler

  const u = await prisma.user.findUnique({ where: { id: userId }, select: { vipLevel: true } });
  if (!u) return;
  // 活动加成(批 4b)。事务外读到的是**快照** —— 用来算这一笔想给多少;
  // 真正扣额度在下面的锁内再读一次(与限领的「锁内复检」同一条家法)。
  const boost = await activeBoostOf(tenant.id, userId, 'rebate');
  const baseRate = rebateRateBps(cfg, u.vipLevel, 0n); // realtime = matrix (当日打码 N/A)
  const rate = rebateRateBps(cfg, u.vipLevel, 0n, boost?.boostBps ?? 0);
  const baseGross = computeRebate(betCents, baseRate);
  const gross = computeRebate(betCents, rate);

  const dateKey = rebateDateKey(args.asOf ?? new Date(), tenantTzOffsetMin(tenant));
  // 日封顶的存储已搬到 `rebate.dailyCapByLevel`(PRD D-10)——留在 `vip.tiers` 数组里的话,
  // 返水页每次保存都要整包提交 `tiers`,而接口对数组不浅合并,会把 VIP 页刚改的等级表打回去。
  const cap = dailyCapCentsFor(block, u.vipLevel);

  const gk = rtKey(venue.key);
  const groupName = venue.name;
  const lockKey = `rebate:${tenant.id}:${userId}:${dateKey}`;

  await prisma.$transaction(async (tx) => {
    // **幂等闸先行**(#160):插得进=首次,插不进=同一业务事实已计提 → 整体 no-op。
    // createMany+skipDuplicates(ADR-21 约束 1,冲突不毒化事务);与下面的计提同事务,
    // 计提回滚则锚一起消失,不烧键位(与 L1 #158 同一结构性保证)。
    // 放在 advisory lock **之前**:重放不必排队等锁,直接短路。
    // **锚行同时记下「这一笔记进了哪一行、多少打码额」**(2026-09-04,冲正面 PRD D-1):
    // 没有这几列,「这一注不算数了」只能按 `bet × 费率` 反算,而那一天要是撞上日封顶截断,
    // 反算会把玩家**别的注**的返水一起减掉。`grantedCents` 要等封顶算完才知道,
    // 在下面回填 —— 同一个事务,要么都在要么都不在。
    const claimed = await tx.rebateAccrualLog.createMany({
      data: [{ tenantId: tenant.id, userId, anchor, turnoverCents: betCents, dateKey, groupKey: gk, reversedBetCents: 0n }],
      skipDuplicates: true,
    });
    if (claimed.count === 0) return; // 已计提过(重投递/双触发/backfill 重发)

    // Serialize per (user, day): all rebate grants for this user/day take the same
    // xact lock, so the cap read below reflects every committed grant and the grant
    // is truncated atomically (no read-then-increment race). Released at tx end.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
    // Today's rebate so far, across ALL groups (per-user daily cap basis) — read
    // under the lock so a concurrent grant can't have slipped in unseen.
    const agg = await tx.rebateSettlement.aggregate({ _sum: { rebateCents: true }, where: { tenantId: tenant.id, userId, dateKey } });
    const already = agg._sum.rebateCents ?? 0n;
    // ── 加成:**扣的是封顶之后的实付差额**(批 4b)────────────────────────
    // 加成把费率抬高 → 毛额变大 → 可能被日封顶截掉。按**毛额**差扣额度的形态是
    // 「截掉的那部分没发给玩家,额度却用掉了」—— 运营说好的 1000 只兑现了 900。
    // 所以两边都过同一个封顶,差额才是这一笔真的多给了多少。
    // 扣减与发钱**同一个事务**:分开写的形态是钱发出去了、额度没扣,静默超发且账目全对。
    let grant = applyDailyCap(gross, already, cap);
    if (boost) {
      const baseGrant = applyDailyCap(baseGross, already, cap);
      const taken = await consumeBoostInTx(tx, {
        tenantId: tenant.id, boostId: boost.id, wantExtraCents: grant - baseGrant,
      });
      // **按真的扣到的数发**,不按自己算的那个数发:额度剩 $3 而这一笔想给 $10 时,
      // 发出去的必须是 $3(PRD §3.4「最后一笔只给到额度用完为止」)。
      grant = baseGrant + taken.extraCents;
    }
    // Accumulator: turnover always += bet (accurate 打码额 for the detail page);
    // rebate += the (possibly capped) grant. Atomic per-row increment.
    await tx.rebateSettlement.upsert({
      where: { tenantId_userId_dateKey_groupKey: { tenantId: tenant.id, userId, dateKey, groupKey: gk } },
      create: { tenantId: tenant.id, userId, dateKey, groupKey: gk, groupName, mode: 'realtime', turnoverCents: betCents, rebateCents: grant },
      update: { turnoverCents: { increment: betCents }, rebateCents: { increment: grant } },
    });
    // 回填实际计提额(冲正据它精确减)。**不能省成「反正等于 gross」** —— 封顶截断后
    // 两者不等,而不等的那一天正是反算会算错的那一天。
    await tx.rebateAccrualLog.update({
      where: { tenantId_anchor: { tenantId: tenant.id, anchor } },
      data: { grantedCents: grant },
    });
    // 明细事件与计提同事务(R1b):grant=0(日上限截断)不发,与旧口径一致。
    if (grant > 0n) {
      await AnalyticsEvents.rebateSettled(tx, {
        tenantId: tenant.id, userId, groupKey: gk, groupName, mode: 'realtime', turnoverCents: betCents, rebateCents: grant, rateBps: rate,
        // 返水明细实时行写游戏名(2026-09-11 PRD `venue-name-vendor-only` §3.3)。
        gameCode: args.gameCode,
      });
    }
  });
}

// How many past days each run re-settles (idempotently). >1 so a scheduler/watch
// outage of up to ~BACKFILL_DAYS-1 days self-heals on recovery instead of permanently
// skipping the un-settled day(s) — settling an already-done day is a cheap no-op
// (row-exists skip). A watermark-based backfill is the scale fix (docs/roadmap.md).
// **数的是「有开着时段的日子」**(2026-09-17 PRD `switch-off-no-backfill` Q3-A):返水开关整天关着的
// 日子跳过、不占名额 —— 按日历数的话关得久一点,关之前开着但还没结的那天就永远轮不到。
const BACKFILL_DAYS = 3;

// Settle daily-mode VIP 打码返水 for one tenant. Re-settles the last BACKFILL_DAYS
// calendar days (tenant tz), each idempotent. Per day: aggregate that day's turnover
// per (user, group) for DAILY-mode groups, compute the rate (matrix by level / tiered
// by that group's daily turnover), apply the per-user daily cap (cumulative across
// groups — realtime rebate already accrued that day counts), 计提入 RebateSettlement
// (领取制:不触账本,玩家手动领取时入账,见 rebateClaim.ts)。Realtime-mode groups are
// handled inline at bet time. Run from the scheduler. creditedCents = 本次计提总额。
export async function settleDailyRebate(tenantId: string, now = new Date(), fail?: FailureNoter): Promise<{ users: number; creditedCents: bigint }> {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
  // 返水开关(PRD D-1):与 VIP 总开关脱钩,VIP 关掉不再连带停返水。
  if (!tenant || !rebateEnabledOf(tenant.config)) return { users: 0, creditedCents: 0n };
  const tz = tenantTzOffsetMin(tenant);
  // 关闭期间的投注不结(PRD `2026-09-17-switch-off-no-backfill`):跑的这一刻开着不够,
  // 要看**那一天**哪几段开着 —— 否则关了又在 3 天内打开,关闭那几天被整天补结。
  const spans = offSpansOrThrow(tenant, 'rebate');
  const dateKeys = backfillDateKeys({
    yesterdayKey: rebatePrevDateKey(rebateDateKey(now, tz)), tzOffsetMin: tz, since: null, spans, want: BACKFILL_DAYS,
  });
  const users = new Set<string>();
  let creditedCents = 0n;
  for (const dateKey of dateKeys) {
    const r = await settleDailyRebateForDate(tenant, tz, dateKey, fail);
    for (const u of r.users) users.add(u);
    creditedCents += r.creditedCents;
  }
  return { users: users.size, creditedCents };
}

// ── 某一天、按 (玩家, 场馆) 分桶的次日结算营业额 ─────────────────────────────────
// **次日结算与返水页「今日已打」共用这一个函数**(PRD `2026-09-11-rebate-tiered-phase2` D-1)。
// 阶梯场馆的「今日已打」原来只读已结算的行,而次日场馆当天没有行 → 一整天都是 0。
// 页面另写一份汇总的形态是「进度条说到第 2 档了,第二天按第 1 档发」,而两处代码单看都对 ——
// 所以口径只有这一份,页面只多传一个「只看这个玩家」。
//
// ⚠️ **不传 `userId` 时查询条件与抽出之前一字不差**(抽之前后同一夹具逐行比对过,见 CHANGELOG)。
// ⚠️ **`userId` 是性能条件,不是口径条件**:结果本来就按玩家分桶,忘了传数值照样对,
//    只是把全租户都汇总了一遍 —— 值抓不到的那一类,所以调用点有源码守卫钉着。
export interface DailyVenueBucket { turnover: bigint; refunded: bigint; groupName: string; cfg: VenueRateConfig }

/**
 * **按(玩家, 场馆)汇总某个时间窗的净有效投注 —— 返水日结与推广日结共用的内核**
 * (PRD `2026-09-17-referral-turnover-commission` §0:抽共用内核,返水那一路逐位不变)。
 *
 * 「哪些游戏进桶、进哪个桶」由调用方的 `resolve` 决定(返回 null = 这款游戏不进桶),
 * 注单源、退款按原注那天归日、系数、下注与回滚分开攒 —— 这些口径只有这一份。
 * 各写一遍的形态是「返水扣了回滚、推广没扣」,两处代码单看都对。
 */
export interface TurnoverBucket<R> { turnover: bigint; refunded: bigint; info: R }

export async function aggregateDailyTurnover<R extends { gk: string }>(
  tenant: Tenant,
  /** 一段或多段半开窗口 `[start, end)`,各段互不重叠(`switchOffSpec.openSegments` 的产物)。
   *  多段 = 一天里开关关过一阵,只算开着的那几段;各段查完累加进同一个桶。 */
  windows: ReadonlyArray<readonly [Date, Date]>,
  resolve: (gameCode: string, kind: 'inhouse' | 'provider') => Promise<R | null>,
  /** `userId` = 只看这一个人;`userIds` = 只看这一批(后台用户列表一页,PRD 2026-10-04-user-list-funds);都不传 = 全租户。 */
  opts: { userId?: string; userIds?: readonly string[] } = {},
): Promise<Map<string, Map<string, TurnoverBucket<R>>>> {
  const tenantId = tenant.id;
  const who = opts.userIds ? { userId: { in: [...opts.userIds] } } : opts.userId ? { userId: opts.userId } : {};

  // 一款游戏的(桶, 附带信息)只解析一次。
  const cache = new Map<string, R | null>();
  async function daily(gameCode: string, kind: 'inhouse' | 'provider') {
    const key = `${kind}:${gameCode}`;
    if (cache.has(key)) return cache.get(key)!;
    const res = await resolve(gameCode, kind);
    cache.set(key, res);
    return res;
  }

  // buckets[userId][groupKey] = { turnover, refunded, info }
  // **下注与回滚分开攒**,最后才 `netTurnoverCents` 相减夹 0 —— 攒在同一个数上的话,
  // 中途某一步为负会让「有没有营业额」这类判断在遍历中间就答错。
  const buckets = new Map<string, Map<string, TurnoverBucket<R>>>();
  // 有效投注 = 原始额 × 逐游戏系数(PRD §3.1,战役 T03)。与实时那一路同一个函数。
  //
  // ⚠️ **下注与回滚必须乘同一个系数**:只乘下注那一边的话,一款系数 50% 的游戏被全额
  // 退款时会往桶里放「+50 打码、−100 回滚」,而这个桶里还攒着同场馆**别的游戏**的营业额 ——
  // 多减掉的那 50 会把别人的返水一起吃掉,且 `netTurnoverCents` 夹 0 只在整桶为负时才看得出来。
  // 乘在两边等价于乘在净额上(同一款游戏同一个系数),而分开乘各自向下取整,误差 ≤1 分且不累积。
  //
  // ⚠️ **venueKey 从上面那个 `daily()` 缓存的结果里拿**(`r.gk` 就是场馆 key),
  // 四个来源调 `eff` 时手里都有那个 `r` —— 那次解析已经做过了,这里**一条新查询都不发**。
  const eff = (gameCode: string, cents: bigint, venueKey: string) =>
    effectiveTurnoverOf(tenant.config, gameCode, cents, { venueKey });
  function bucketOf(userId: string, r: R) {
    let g = buckets.get(userId); if (!g) { g = new Map(); buckets.set(userId, g); }
    let cur = g.get(r.gk);
    if (!cur) { cur = { turnover: 0n, refunded: 0n, info: r }; g.set(r.gk, cur); }
    return cur;
  }
  function add(userId: string, r: R, bet: bigint) { bucketOf(userId, r).turnover += bet; }
  function subRefund(userId: string, r: R, refund: bigint) { bucketOf(userId, r).refunded += refund; }

  // 三个明细源全部 groupBy 下推数据库(批四 ③,2026-08-25)。此前逐行拉当日全部注单
  // 进内存累加 —— 按日活 10 万估算是**每天数百万行明细**,这是评估「规模 = 极小」
  // 登记项里最大的一处。下推后进程只拿到 (用户, 游戏) 的聚合行,行数 = 活跃用户 × 玩过的
  // 游戏数,低两个量级;求和在库里做(int8 sum,Prisma 回 BigInt,零浮点)。
  // 每段各查一遍、累加进同一个桶。退款按**原注**时刻归段:原注落在关闭时段的退款不扣开着时段的营业额。
  for (const [start, end] of windows) {
    const rounds = await prisma.gameRound.groupBy({
      by: ['userId', 'game'],
      where: { tenantId, ...who, status: 'SETTLED', createdAt: { gte: start, lt: end } },
      _sum: { betAmount: true },
    });
    for (const r of rounds) { const d = await daily(r.game, 'inhouse'); if (d) add(r.userId, d, eff(r.game, r._sum.betAmount ?? 0n, d.gk)); }
    const pts = await prisma.providerTransaction.groupBy({
      by: ['userId', 'gameCode'],
      where: { tenantId, ...who, type: 'BET', createdAt: { gte: start, lt: end } },
      _sum: { amount: true },
    });
    for (const p of pts) { if (!p.gameCode) continue; const d = await daily(p.gameCode, 'provider'); if (d) add(p.userId, d, eff(p.gameCode, p._sum.amount ?? 0n, d.gk)); }
    // **被撤销的注不算营业额**(2026-09-04 盘点 #1)。此前这一支只加 BET、不减 REFUND ——
    // 回滚退了钱,那一注照样按全额算返水。cryptogame 的部分回滚是常态,不是边缘情况。
    // 归日按**原注那一天**(PRD D-6):REFUND 行的 createdAt 是回滚**到达**时刻,
    // 照它归日就是拿玩家 D+1 的营业额去抵 D 的回滚,他 D+1 的返水被吃掉,而两处代码单看都对。
    for (const r of await refundsByOriginalBetDay(tenantId, start, end, opts.userIds ?? opts.userId)) {
      if (!r.gameCode) continue;
      const d = await daily(r.gameCode, 'provider');
      if (d) subRefund(r.userId, d, eff(r.gameCode, r.refundCents, d.gk));
    }
    // **和局退本的局不算营业额**(PRD 2026-10-11-live-push-void):三方真人局派彩正好等于下注,
    // 认定时冲正件只冲得掉实时那几样;日结每天从原始下注重算,这里不减就会照算全额。
    // 与上面减撤单同一个形状、同一个归日(原注那一刻);只减认定记录里「还要额外扣」的那部分 ——
    // 认定后又被取消时,取消写的 REFUND 已由上面那一支减过,不许再减一次。
    for (const v of await pushVoidDeductByBetDay(tenantId, start, end, opts.userIds ?? opts.userId)) {
      const d = await daily(v.gameCode, 'provider');
      if (d) subRefund(v.userId, d, eff(v.gameCode, v.deductCents, d.gk));
    }
    // 第三源:六合彩注单(WON/LOST 计,和局/撤单不计;按 settledAt 归日,与派彩同日)。玩法码 <code>:<play> 归「彩票」组。
    const lbets = await prisma.lotteryBet.groupBy({
      by: ['userId', 'lotteryCode', 'play'],
      where: { tenantId, ...who, status: { in: ['WON', 'LOST'] }, settledAt: { gte: start, lt: end } },
      _sum: { amountCents: true },
    });
    // **必须用 `gameCodeFor`**(2026-09-04 盘点 #8):这里原来手拼 `${lotteryCode}:${play}`,
    // 与 2026-07-25 那个 P0 同形 —— 拼错一个分隔符,`LOTTERY_CODE_PREFIXES` 的前缀匹配落空,
    // 六合彩返水按「原创」组算,而原创组没配日结返水时**一分不发且零报错**。
    // ⚠️ 参数顺序与拼接顺序**相反**(`(play, lotteryCode)`),写反了值仍然像个合法字符串。
    for (const b of lbets) { const code = gameCodeFor(b.play, b.lotteryCode); const d = await daily(code, 'inhouse'); if (d) add(b.userId, d, eff(code, b._sum.amountCents ?? 0n, d.gk)); }
  }

  return buckets;
}

// ⚠️ **不传 `userId` 时查询条件与抽出之前一字不差**(抽之前后同一夹具逐行比对过,见 CHANGELOG)。
// ⚠️ **`userId` 是性能条件,不是口径条件**:结果本来就按玩家分桶,忘了传数值照样对,
//    只是把全租户都汇总了一遍 —— 值抓不到的那一类,所以调用点有源码守卫钉着。
export async function aggregateDailyVenueBuckets(
  tenant: Tenant, tz: number, dateKey: string, opts: { userId?: string } = {},
): Promise<Map<string, Map<string, DailyVenueBucket>>> {
  const block: RebateBlock = rebateBlockOf(tenant.config);
  // 返回 null 的三种情况,含义各不相同但结果一样 —— **这一天这款游戏不进日结桶**:
  //   · 在返水排除名单里(算流水、不参与返水,PRD D-7);
  //   · 归不到任何场馆(未归属,fail-closed);
  //   · 归到了,但那一行还没定价、或它配的是实时结算(实时那条在下注时就算过了)。
  const resolve = async (gameCode: string, kind: 'inhouse' | 'provider') => {
    if (isRebateExcluded(block, gameCode)) return null;
    const venue = await venueOfGame(tenant.id, gameCode, kind);
    const cfg = venue ? venueRateConfig(block, venue.key) : null;
    return venue && cfg && cfg.mode === 'daily' ? { gk: venue.key, groupName: venue.name, cfg } : null;
  };
  // 只算返水开关**开着的时段**(PRD `2026-09-17-switch-off-no-backfill` §3.2)。次日结算与「今日已打」
  // 都经这里,所以两者同口径;记录损坏抛出 —— 结算记失败亮黄灯,「今日已打」返回 failed。
  const [dayStart, dayEnd] = rebateDayWindowUtc(dateKey, tz);
  const segments = openSegments(dayStart, dayEnd, null, offSpansOrThrow(tenant, 'rebate'));
  if (segments.length === 0) return new Map();
  const raw = await aggregateDailyTurnover(tenant, segments, resolve, opts);
  const out = new Map<string, Map<string, DailyVenueBucket>>();
  for (const [userId, groups] of raw) {
    const g = new Map<string, DailyVenueBucket>();
    for (const [gk, b] of groups) g.set(gk, { turnover: b.turnover, refunded: b.refunded, groupName: b.info.groupName, cfg: b.info.cfg });
    out.set(userId, g);
  }
  return out;
}

/**
 * 这个玩家**今天**在各次日结算场馆的净有效投注(返水页「今日已打」、游戏页阶梯标签、360 抽屉)。
 * 与次日结算**同一个函数**(`aggregateDailyVenueBuckets`)、同一个夹 0 口径(`netTurnoverCents`)——
 * 所以同一份注单 + 同一份配置下,今天看到的数就是明天结出来的营业额。
 *
 * **失败返回 `failed`,绝不返回 0**(PRD §3.8):把失败吞成 0 正是这一期要修的缺陷的另一种来法
 * (阶梯卡片说「未达档 · 再打 $500」,而玩家可能早到了第 2 档)。失败同时写一条服务端错误日志 ——
 * 只在页面上说「取不到」的话,运营那一侧看不见。
 */
export async function todayDailyVenueTurnover(
  tenant: Tenant, userId: string, now = new Date(),
): Promise<{ status: 'ok'; byVenue: Map<string, bigint> } | { status: 'failed' }> {
  const tz = tenantTzOffsetMin(tenant);
  try {
    const buckets = await aggregateDailyVenueBuckets(tenant, tz, rebateDateKey(now, tz), { userId });
    const byVenue = new Map<string, bigint>();
    for (const [venueKey, b] of buckets.get(userId) ?? new Map<string, DailyVenueBucket>()) {
      byVenue.set(venueKey, netTurnoverCents(b.turnover, b.refunded));
    }
    return { status: 'ok', byVenue };
  } catch (e) {
    console.error('[rebate] 今日实时流水汇总失败', { tenantId: tenant.id, userId }, e);
    return { status: 'failed' };
  }
}

// Settle exactly one calendar day for one tenant. Idempotent by (user,dateKey,group).
async function settleDailyRebateForDate(tenant: Tenant, tz: number, dateKey: string, fail?: FailureNoter): Promise<{ users: Set<string>; creditedCents: bigint }> {
  const tenantId = tenant.id;
  const block: RebateBlock = rebateBlockOf(tenant.config);
  // 这一天按 (玩家, 场馆) 分好的桶 —— 与返水页「今日已打」是同一个函数(见 `aggregateDailyVenueBuckets`)。
  const buckets = await aggregateDailyVenueBuckets(tenant, tz, dateKey);

  const users = new Set<string>();
  let creditedCents = 0n;
  for (const [userId, groups] of buckets) {
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { vipLevel: true } });
    if (!u) continue;
    users.add(userId);
    const cap = dailyCapCentsFor(block, u.vipLevel); // 存储已搬到 rebate.dailyCapByLevel(PRD D-10)
    // 活动加成(批 4b)。**一个玩家读一次**,不在分组循环里逐组重读 ——
    // 加成是按玩家给的、与分组无关,放进内层就是一个玩家几次同样的查询。
    // 这里读到的是快照;真正扣额度在每组各自的事务里锁内再读一次。
    const boost = await activeBoostOf(tenantId, userId, 'rebate');
    // Cross-group cumulative starts from what's ALREADY been rebated that day (realtime
    // rows + any daily rows from a prior partial run).
    let already = (await prisma.rebateSettlement.aggregate({ _sum: { rebateCents: true }, where: { tenantId, userId, dateKey } }))._sum.rebateCents ?? 0n;
    for (const [gkRaw, b] of groups) {
      const gk = dyKey(gkRaw); // mode-namespaced so realtime rows can't shadow it
      const existing = await prisma.rebateSettlement.findUnique({ where: { tenantId_userId_dateKey_groupKey: { tenantId, userId, dateKey, groupKey: gk } } });
      if (existing) continue; // already settled (idempotent)
      const turnover = netTurnoverCents(b.turnover, b.refunded); // 减完夹到 0(负营业额会让费率档与日封顶一起算反)
      const baseRate = rebateRateBps(b.cfg, u.vipLevel, turnover);
      const rate = rebateRateBps(b.cfg, u.vipLevel, turnover, boost?.boostBps ?? 0);
      // 两边都过同一个封顶,差额才是这一笔真的多给了多少 —— 见实时那一段的说明。
      const baseGrant = applyDailyCap(computeRebate(turnover, baseRate), already, cap);
      let grant = applyDailyCap(computeRebate(turnover, rate), already, cap);
      try {
        await prisma.$transaction(async (tx) => {
          // 加成扣额度与落 settlement **同一个事务**:分开写的形态是钱记上了、额度没扣。
          if (boost) {
            const taken = await consumeBoostInTx(tx, {
              tenantId, boostId: boost.id, wantExtraCents: grant - baseGrant,
            });
            grant = baseGrant + taken.extraCents; // 按真的扣到的数发(额度不够只给到用完为止)
          }
          // 领取制:只落 settlement(可领取分子)+ 明细事件(同事务,R1b),不触账本。
          await tx.rebateSettlement.create({ data: { tenantId, userId, dateKey, groupKey: gk, groupName: b.groupName, mode: 'daily', turnoverCents: turnover, rebateCents: grant } });
          if (grant > 0n) {
            await AnalyticsEvents.rebateSettled(tx, { tenantId, userId, groupKey: gk, groupName: b.groupName, mode: 'daily', turnoverCents: turnover, rebateCents: grant, rateBps: rate, dateKey });
          }
        });
      } catch (e) {
        // catch 照旧不阻断（一个分组失败不该拖垮剩下的用户），但**不再不留痕**（盘点 #5）——
        // 失败的形态是「这个玩家这一组的返水一分没有」，而租户级计数看不见他：
        // 租户没抛，tenantErrors 是 0，判据读的又只有它 → 服务状况页恒绿。
        //
        // ⚠️ **P2002 不算失败**：那是并发重结算的输家，行已经在库里了、玩家一分没少拿。
        // 把它记进去的后果是「正常的也黄」—— 一页里只要有一行永远黄着，整页就没人看了。
        if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) fail?.noteItem(e);
        continue; // 下一轮自愈（幂等）；must not abort the remaining users
      }
      already += grant;
      if (grant > 0n) creditedCents += grant;
    }
  }
  return { users, creditedCents };
}

// Scheduler entry: settle daily rebate for every active tenant (idempotent).
export async function settleDailyRebateAll(now = new Date()): Promise<{ tenants: number; creditedCents: string } & SweepFailures> {
  const tenants = await prisma.tenant.findMany({ where: { status: 'ACTIVE' }, select: { id: true } });
  let credited = 0n;
  // catch 照旧不阻断(一个租户失败不该拖垮整轮),但**不再不留痕** ——
  // 失败的形态是「那个租户的玩家当天返水一分没有」,而此前服务状况页是绿的。
  //
  // 同一个计数器往下传到逐组那一层(盘点 #5):整个租户塌了记 tenantErrors,
  // 租户跑完但某几个「用户×分组」没结算成记 itemErrors。**只记租户级的话,
  // 「这个租户里 30 个玩家的返水没发」与「一切正常」在页面上完全同形。**
  const fail = failureNoter();
  for (const t of tenants) {
    try { credited += (await settleDailyRebate(t.id, now, fail)).creditedCents; } catch (e) { fail.note(e); }
  }
  return { tenants: tenants.length, creditedCents: credited.toString(), ...failureSummary(fail) };
}

// ── 被撤销的注:营业额口径与返水冲正 ─────────────────────────────────────────

/**
 * 窗口内**原注**对应的回滚额,按 (用户, 原注游戏码) 聚合。
 *
 * **归日按原注那一天**(PRD D-6):REFUND 行自己的 `createdAt` 是回滚**到达**时刻,
 * 而日结三个源都按「当日窗口内的 createdAt」取 —— 照 REFUND 自己的时间减,就是拿玩家
 * D+1 的营业额去抵 D 的回滚,他 D+1 的返水被吃掉,而两处代码单看都对
 * (纪律「时钟 = 此刻」那一类)。所以这里经 `referenceTxRef` 回查原 BET 行,按它归日。
 *
 * `COALESCE(referenceTxRef, refundsTxRef)`:前者是 cryptogame 的回指列,后者是 PP 时代
 * 每 BET 至多一笔 REFUND 的那一列。PP 直连已退役,但**存量行还在库里**,
 * 只认一列会把它们整批漏掉(而漏掉是静默的:少减 = 多发)。
 *
 * 周/月礼金活跃门槛(`vipRewards.rawTurnoverByUser`)吃的是同一个函数 —— 各写一遍的形态是
 * 「返水扣了、活跃门槛没扣」,被撤销的注仍然顶得起礼金。
 */
export async function refundsByOriginalBetDay(
  tenantId: string, start: Date, end: Date,
  /** 只看这个玩家(返水页「今日已打」那一路,PRD `2026-09-11-rebate-tiered-phase2`),
   *  或只看这一批(后台用户列表一页,PRD `2026-10-04-user-list-funds`)。
   *  不传 = 全租户,SQL 与原来一字不差(次日结算、礼金活跃门槛都走这一档)。 */
  userId?: string | readonly string[],
): Promise<Array<{ userId: string; gameCode: string | null; refundCents: bigint }>> {
  return prisma.$queryRaw<Array<{ userId: string; gameCode: string | null; refundCents: bigint }>>`
    SELECT b."userId" AS "userId", b."gameCode" AS "gameCode", SUM(r."amount")::bigint AS "refundCents"
    FROM "ProviderTransaction" r
    JOIN "ProviderTransaction" b
      ON b."provider" = r."provider"
     AND b."tenantId" = r."tenantId"
     AND b."userId"   = r."userId"
     AND b."txRef"    = COALESCE(r."referenceTxRef", r."refundsTxRef")
    WHERE r."tenantId" = ${tenantId}
      AND r."type" = 'REFUND'
      ${typeof userId === 'string' ? Prisma.sql`AND r."userId" = ${userId}`
        : userId ? Prisma.sql`AND r."userId" = ANY(${[...userId]}::text[])` : Prisma.empty}
      AND b."type" = 'BET'
      AND b."createdAt" >= ${start}::timestamptz AT TIME ZONE 'UTC'
      AND b."createdAt" <  ${end}::timestamptz AT TIME ZONE 'UTC' 
    GROUP BY b."userId", b."gameCode"`;
}

export interface RebateReversalResult {
  /** 传进来几个锚。 */
  anchors: number;
  /** 其中有几个真的有计提行。 */
  hit: number;
  reversedCents: bigint;
  turnoverCents: bigint;
  /** 存量计提行(没有 grantedCents)→ 减多少无从谈起,**跳过并留痕**。 */
  legacySkipped: number;
  /** 迟到回滚:该注走日结模式,而那一天那一组**已经日结过**(行建出来就不再重算)。
   *  PRD D-5:那部分返水**不追**(PO 2026-09-04 明写接受)—— 接受的是「不追」,
   *  不是「看不见」,所以它必须变成一个数。 */
  lateAfterDailySettle: number;
  /** 没有计提行(VIP 关着 / 该组没配返水 / 该组是日结模式)。 */
  noAccrual: number;
}

/**
 * 冲正这一注当初计提出去的实时返水。**由 `roundReversal.reverseRoundEffects` 统一调用**,
 * 别在退款路径里各写一遍(那正是 2026-08-07 修返佣时漏掉返水的形状)。
 *
 * **不触账本**:返水是账本外应计(计提只加计数器,玩家领取时才 `postJournal`),
 * 所以冲正也只改计数器。给它加分录会凭空造出一笔没有对手方的钱。
 *
 * 已经被领走的那部分**记「欠」**(PRD D-2 选 b):`rebateCents` 允许落到 `claimedCents`
 * 之下,由后续计提抵扣,玩家侧可领取夹到 0(见 `rebateClaim.ts`)。
 */
export async function reverseRebateForAnchors(
  tx: Prisma.TransactionClient,
  args: { tenantId: string; userId: string; anchors: string[]; dateKey: string; ratioNum?: bigint; ratioDen?: bigint },
): Promise<RebateReversalResult> {
  const num = args.ratioNum ?? 1n;
  const den = args.ratioDen ?? 1n;
  const out: RebateReversalResult = {
    anchors: args.anchors.length, hit: 0, reversedCents: 0n, turnoverCents: 0n,
    legacySkipped: 0, lateAfterDailySettle: 0, noAccrual: 0,
  };
  if (args.anchors.length === 0) return out;

  // 那一天那一组是不是已经日结过 —— 只在真的遇到「没有计提行」时才查(一次,不逐锚查)。
  let dailySettled: boolean | null = null;
  const isDailySettled = async () => {
    if (dailySettled === null) {
      dailySettled = (await tx.rebateSettlement.count({
        where: { tenantId: args.tenantId, userId: args.userId, dateKey: args.dateKey, mode: 'daily' },
      })) > 0;
    }
    return dailySettled;
  };

  for (const anchor of args.anchors) {
    // 锁锚行:三条调用路径各自都已经锁住了原注/期次,这一道是让本函数**单独拿出来也安全**。
    const rows = await tx.$queryRaw<Array<{
      grantedCents: bigint | null; turnoverCents: bigint | null; reversedBetCents: bigint | null;
      dateKey: string | null; groupKey: string | null;
    }>>`
      SELECT "grantedCents", "turnoverCents", "reversedBetCents", "dateKey", "groupKey"
      FROM "RebateAccrualLog"
      WHERE "tenantId" = ${args.tenantId} AND "anchor" = ${anchor}
      FOR UPDATE`;
    const row = rows[0];
    if (!row) {
      out.noAccrual++;
      // 日结模式 + 那一天已经结过 = 这笔回滚迟到了(D-5 接受项)。没结过的话,
      // 上面 `settleDailyRebateForDate` 的营业额口径会把它扣掉,不算缺口。
      if (await isDailySettled()) out.lateAfterDailySettle++;
      continue;
    }
    out.hit++;
    const d = rebateReverseDelta(row, num, den);
    if (d.legacy) { out.legacySkipped++; continue; } // 存量行:不静默,计数在这里
    if (d.rebateCents === 0n && d.turnoverCents === 0n) continue;

    const hit = await tx.rebateSettlement.updateMany({
      where: { tenantId: args.tenantId, userId: args.userId, dateKey: row.dateKey!, groupKey: row.groupKey! },
      data: { rebateCents: { decrement: d.rebateCents }, turnoverCents: { decrement: d.turnoverCents } },
    });
    // 锚行说它记进了某一行,而那一行不在 —— 这不是常态,是数据被别处改过。
    // 抛出去让 `reverseRoundEffects` 计一次失败并留痕(其余几样照撤)。
    if (hit.count === 0) {
      throw new Error(`返水计提行不见了:anchor=${anchor} dateKey=${row.dateKey} groupKey=${row.groupKey}`);
    }
    await tx.$executeRaw`
      UPDATE "RebateAccrualLog" SET "reversedBetCents" = ${d.reversedBetTotalCents}
      WHERE "tenantId" = ${args.tenantId} AND "anchor" = ${anchor}`;
    out.reversedCents += d.rebateCents;
    out.turnoverCents += d.turnoverCents;
  }
  return out;
}
