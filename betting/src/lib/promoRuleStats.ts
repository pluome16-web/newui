import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { requiresOptIn } from './promoOptInSpec';
import { parseRuleSpec } from './promoRules';
import { tenantTzOffsetMin } from './tenant';
import { listPromoRuleBudgets } from './rewardBudgetAdmin';
import {
  CASH_GRANT_AGG, CASH_PRIMITIVE, LOCKED_GRANT_AGG, LOCKED_GRANT_ROWS, type CashAggRow, type LockedAggRow,
} from './promoGrantSql';
import {
  TREND_DAYS, clampStatsDays, completionBps, costRateBps, dayKeySeries,
  statsWindowStart, trendRange, trendStartUtc, type StatsWindow,
} from './promoStatsSpec';
import { ACCOUNT_CURRENCY } from './money';

// 单条活动的**数据下钻**查询层(PRD `2026-08-08-ai-campaign-spec-generation.md` §3.3)。
//
// ── 它回答什么 ────────────────────────────────────────────────────────────
// 运营在活动列表点开一条活动,想知道的是「这个活动到底怎么样」:
// 发了多少笔、给了多少人、真花了多少钱、有多少没兑付掉、撬动了多少流水、预算还剩多少。
// 在此之前这些数只在**全部活动一览**的报表里有,而那张表按窗口聚合、一行一条活动 ——
// 想看单条活动的历史趋势只能自己按天翻。
//
// ── 两种钱分开算,永远不相加 ───────────────────────────────────────────────
// 见 `promoGrantSql` 的文件头。**纯现金活动(亏损返现走现金档、手动发现金)此前在
// 「活动 ROI」报表里显示为零** —— 不是数据丢了,是那张表只统计了锁定奖金。
// 本批把现金口径补进来,报表与下钻走同一份 SQL 片段。
//
// ── 口径不在这里 ──────────────────────────────────────────────────────────
// 窗口怎么切、比率怎么算,全在 `promoStatsSpec`(纯层,能喂真实值跑)。
// 这一层只负责:查库 → 组装。判定留在这里就只能靠"跑一次真实聚合"来验(纪律 ②ˣ)。

export interface StatsWindowInfo {
  /** null = 全期。 */
  days: StatsWindow | null;
  /** 窗口下界(ISO);全期为 null。 */
  fromIso: string | null;
}

export interface LockedStats {
  grants: number;
  players: number;
  grantedCents: bigint;
  convertedCents: bigint;
  forfeitedCents: bigint;
  wageringCents: bigint;
  completed: number;
  active: number;
  forfeitedCount: number;
  costRateBps: number;
  completionBps: number;
}

export interface CashStats {
  grants: number;
  players: number;
  amountCents: bigint;
}

export interface TrendPoint {
  day: string;
  lockedCents: bigint;
  lockedGrants: number;
  cashCents: bigint;
  cashGrants: number;
}

export interface RuleBudgetView {
  /** rule = 规则自有预算;campaign = 挂在(已退役的)活动档案上;none = spec 没声明。 */
  kind: 'rule' | 'campaign' | 'none';
  mode: string | null;
  /** false = 没有预算行 = **停发中**(不是"无限额")。 */
  configured: boolean;
  /** null 且 configured=true = 显式无限额。 */
  budgetCents: bigint | null;
  grantedCents: bigint;
  remainingCents: bigint | null;
  exhausted: boolean;
}

/**
 * 报名情况(2026-09-13 报名制)。**这条活动不要求报名时整块为 null** ——
 * 不是「0 人」:两者在界面上的含义完全不同(前者「这活动不用报名」,后者「一个人都没来」)。
 */
export interface OptInStats {
  /** 报了名的总人数。 */
  enrolled: number;
  /**
   * 报了名、但这条活动**还没给他发过钱**的人数。
   *
   * 这是运营真正要盯的数:他们已经做了该做的动作(点了「参与活动」),却还没拿到 ——
   * 要么条件还没满足(正常,等着),要么条件配错了(不正常,该改)。
   * 只看「报名人数」看不出这一层;只看「发放人数」也看不出 ——
   * 必须是这两个数的差,所以在这里算好给出去,不让界面自己相减。
   */
  enrolledNotGranted: number;
  /** 最近报名的几个人。**不是全量名单** —— 界面上必须写明只显示最近 N 条。 */
  recent: Array<{ userId: string; playerNo: string | null; username: string; enrolledAtIso: string }>;
  /** `recent` 的条数上限,给界面拼那句「只显示最近 N 条」用 —— 别在界面里手抄这个数。 */
  recentLimit: number;
}

/** 最近报名名单的条数。抽屉里放得下、又够回答「刚才是谁报的」。 */
export const OPT_IN_RECENT_LIMIT = 20;

export interface RuleStats {
  ruleId: string;
  displayName: string;
  status: string;
  triggerKind: string;
  window: StatsWindowInfo;
  locked: LockedStats;
  cash: CashStats;
  /** 带进度机制的活动才有(连中/连输/活跃天/周期累计);其余为 null。 */
  inProgressUsers: number | null;
  /** 要求报名的活动才有;不要求的为 null(见 `OptInStats` 的说明)。 */
  optIn: OptInStats | null;
  budget: RuleBudgetView;
  trend: TrendPoint[];
  trendDays: number;
}

const CUR = ACCOUNT_CURRENCY;

/** 空聚合 —— 一条还没发过钱的活动走这里,而不是让调用方处理 undefined。 */
const EMPTY_LOCKED: LockedAggRow = {
  grants: 0, players: 0, granted: 0n, converted: 0n, wagering: 0n,
  completed: 0, active: 0, forfeited_cnt: 0, forfeited: 0n,
};
const EMPTY_CASH: CashAggRow = { grants: 0, players: 0, amount: 0n };

/**
 * 一条活动的全部下钻数据。**规则不属于本租户时返回 null** ——
 * 调用方据此回 404,而不是把别家的数据算出来再丢掉(算出来就已经越权读了)。
 */
/**
 * 报名情况的三个数。**只在这条活动要求报名时被调用**(见调用点)。
 *
 * 「报了名但还没拿到钱」用 `NOT EXISTS` 下推到 SQL,不把两边的 userId 拉进内存再相减 ——
 * 一条活动报名上万人时,内存做差就是把整张表搬进进程(「规模 = 极小」那条盲区的老形态)。
 * 两条查询都带 `tenantId`,`rawSqlTenantGuard` 扫得到。
 */
async function optInStats(tenantId: string, ruleId: string): Promise<OptInStats> {
  const [enrolled, notGrantedRows, recent] = await Promise.all([
    prisma.promoEnrollment.count({ where: { tenantId, ruleId } }),
    prisma.$queryRaw<Array<{ n: number }>>`
      SELECT COUNT(*)::int AS n
      FROM "PromoEnrollment" e
      WHERE e."tenantId" = ${tenantId} AND e."ruleId" = ${ruleId}
        AND NOT EXISTS (
          SELECT 1 FROM "RewardGrant" r
          WHERE r."tenantId" = e."tenantId" AND r."ruleId" = e."ruleId" AND r."userId" = e."userId"
        )`,
    prisma.promoEnrollment.findMany({
      where: { tenantId, ruleId },
      orderBy: { enrolledAt: 'desc' },
      take: OPT_IN_RECENT_LIMIT,
      select: { userId: true, enrolledAt: true },
    }),
  ]);

  // 玩家编号 / 用户名单独取:报名表刻意不建 Prisma 关系字段(与出款义务、费率加成同一处理),
  // 所以这里按 id 批量查一次,而不是 include。
  const users = recent.length
    ? await prisma.user.findMany({
      where: { tenantId, id: { in: recent.map((r) => r.userId) } },
      select: { id: true, playerNo: true, username: true },
    })
    : [];
  const byId = new Map(users.map((u) => [u.id, u]));

  return {
    enrolled,
    enrolledNotGranted: notGrantedRows[0]?.n ?? 0,
    recent: recent.map((r) => ({
      userId: r.userId,
      playerNo: byId.get(r.userId)?.playerNo ?? null,
      username: byId.get(r.userId)?.username ?? '(已删除)',
      enrolledAtIso: r.enrolledAt.toISOString(),
    })),
    recentLimit: OPT_IN_RECENT_LIMIT,
  };
}

export async function promoRuleStats(
  tenantId: string, ruleId: string, opts: { days?: unknown; now?: Date } = {},
): Promise<RuleStats | null> {
  const rule = await prisma.promoRule.findFirst({
    where: { id: ruleId, tenantId },
    select: { id: true, displayName: true, status: true, triggerKind: true, spec: true },
  });
  if (!rule) return null;

  // 规则已确认属于本租户,租户行必然存在 —— 用 OrThrow 让"居然不存在"这种数据损坏
  // 立刻炸出来,而不是悄悄退回 UTC+8 默认时区(那会让整张趋势图按错误的日界归日)。
  const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
  const offsetMin = tenantTzOffsetMin(tenant);
  const now = opts.now ?? new Date();
  const days = clampStatsDays(opts.days);
  const since = statsWindowStart(now, days, offsetMin);

  // 窗口条件:全期就整段不加(**不是加一个很早的日期**)—— 加"很早的日期"要么
  // 挑一个魔数,要么按建表时间猜,两者都会在存量数据更老时静默截断。
  const lockedWindow = since ? Prisma.sql`AND g."createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC'` : Prisma.empty;
  const cashWindow = since ? Prisma.sql`AND r."createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC'` : Prisma.empty;
  const trendFrom = trendStartUtc(now, offsetMin);

  const parsed = parseRuleSpec(rule.spec);
  const hasProgress = parsed.ok && !!parsed.spec.progress;
  const wantsOptIn = parsed.ok && requiresOptIn(parsed.spec);

  const [lockedRows, cashRows, lockedTrend, cashTrend, inProgressUsers, budget, optIn] = await Promise.all([
    // 锁定侧两条查询(聚合 + 趋势)都要带 `LOCKED_GRANT_ROWS`:周期结算现金档的占位行
    // 不是锁定奖金,那笔钱在下面的现金侧已经记过一次(X2,见 `promoGrantSql` 的说明)。
    prisma.$queryRaw<LockedAggRow[]>`
      SELECT ${LOCKED_GRANT_AGG}
      FROM "BonusGrant" g
      WHERE g."tenantId" = ${tenantId} AND g."ruleId" = ${ruleId} AND g.currency = ${CUR}
        AND ${LOCKED_GRANT_ROWS}
        ${lockedWindow}`,
    prisma.$queryRaw<CashAggRow[]>`
      SELECT ${CASH_GRANT_AGG}
      FROM "RewardGrant" r
      WHERE r."tenantId" = ${tenantId} AND r."ruleId" = ${ruleId} AND r.currency = ${CUR}
        AND r.primitive = ${CASH_PRIMITIVE}
        ${cashWindow}`,
    // 趋势按**租户时区**归日:`+ offset 分钟`把时刻平移到租户墙钟再截日期,
    // 与纯层 `statsDayKey` 是同一个手法。直接 to_char 会按 UTC 归日,跨日界的发放
    // 会落到前一天 —— 而这在服务器与租户同区时完全看不出来。
    prisma.$queryRaw<Array<{ day: string; cents: bigint; n: number }>>`
      SELECT to_char(g."createdAt" + make_interval(mins => ${offsetMin}::int), 'YYYY-MM-DD') AS day,
             COALESCE(SUM(g."amountCents"), 0)::bigint AS cents, COUNT(*)::int AS n
      FROM "BonusGrant" g
      WHERE g."tenantId" = ${tenantId} AND g."ruleId" = ${ruleId} AND g.currency = ${CUR}
        AND ${LOCKED_GRANT_ROWS}
        AND g."createdAt" >= ${trendFrom}::timestamptz AT TIME ZONE 'UTC'
      GROUP BY 1`,
    prisma.$queryRaw<Array<{ day: string; cents: bigint; n: number }>>`
      SELECT to_char(r."createdAt" + make_interval(mins => ${offsetMin}::int), 'YYYY-MM-DD') AS day,
             COALESCE(SUM(r."amountCents"), 0)::bigint AS cents, COUNT(*)::int AS n
      FROM "RewardGrant" r
      WHERE r."tenantId" = ${tenantId} AND r."ruleId" = ${ruleId} AND r.currency = ${CUR}
        AND r.primitive = ${CASH_PRIMITIVE} AND r."createdAt" >= ${trendFrom}::timestamptz AT TIME ZONE 'UTC'
      GROUP BY 1`,
    // 「进行中」= 已经攒了进度但还没达标发放的人(发放成功后 count 归零)。
    hasProgress
      ? prisma.promoProgress.count({ where: { tenantId, ruleId, count: { gt: 0 } } })
      : Promise.resolve(null),
    ruleBudgetView(tenantId, ruleId, rule.spec),
    // ── 报名情况(2026-09-13)。**不要求报名的活动一次查询都不发**。 ────────────
    wantsOptIn ? optInStats(tenantId, ruleId) : Promise.resolve(null),
  ]);

  const l = lockedRows[0] ?? EMPTY_LOCKED;
  const c = cashRows[0] ?? EMPTY_CASH;

  return {
    ruleId: rule.id,
    displayName: rule.displayName,
    status: rule.status,
    triggerKind: rule.triggerKind,
    window: { days, fromIso: since ? since.toISOString() : null },
    locked: {
      grants: l.grants, players: l.players,
      grantedCents: l.granted, convertedCents: l.converted,
      forfeitedCents: l.forfeited, wageringCents: l.wagering,
      completed: l.completed, active: l.active, forfeitedCount: l.forfeited_cnt,
      costRateBps: costRateBps(l.granted, l.converted),
      completionBps: completionBps(l.completed, l.grants),
    },
    cash: { grants: c.grants, players: c.players, amountCents: c.amount },
    inProgressUsers,
    optIn,
    budget,
    trend: mergeTrend(lockedTrend, cashTrend, now, offsetMin),
    trendDays: TREND_DAYS,
  };
}

/**
 * 把两条序列并成一张逐日表,并**零填充**没有发放的那些天。
 *
 * 不填零的话没发放的那天会在图上直接消失,相邻两天被连成一条斜线 ——
 * 看起来像"这几天一直在缓慢发放",而真相是那几天一分没发。
 */
function mergeTrend(
  locked: Array<{ day: string; cents: bigint; n: number }>,
  cash: Array<{ day: string; cents: bigint; n: number }>,
  now: Date, offsetMin: number,
): TrendPoint[] {
  const lm = new Map(locked.map((r) => [r.day, r]));
  const cm = new Map(cash.map((r) => [r.day, r]));
  const { fromKey, toKey } = trendRange(now, offsetMin);
  return dayKeySeries(fromKey, toKey).map((day) => ({
    day,
    lockedCents: lm.get(day)?.cents ?? 0n,
    lockedGrants: lm.get(day)?.n ?? 0,
    cashCents: cm.get(day)?.cents ?? 0n,
    cashGrants: cm.get(day)?.n ?? 0,
  }));
}

/**
 * 预算视图。**rule 档复用 `listPromoRuleBudgets`**(配置页读的是同一份)——
 * 另写一份的形态是配置页说「还剩 $50」而下钻说「还剩 $80」。
 *
 * campaign 档是迁移期产物(预算挂在已退役的活动档案上)。生产上已无此类规则,
 * 但 DSL 仍能表达,所以这里**照实读出来**而不是显示成"没有预算" ——
 * 后者会让人以为这条活动不受限额约束,而它其实受。
 */
async function ruleBudgetView(tenantId: string, ruleId: string, spec: unknown): Promise<RuleBudgetView> {
  const parsed = parseRuleSpec(spec);
  if (!parsed.ok) return { kind: 'none', mode: null, configured: false, budgetCents: null, grantedCents: 0n, remainingCents: null, exhausted: false };
  const ref = parsed.spec.budgetRef;

  if (ref.kind === 'rule') {
    const row = (await listPromoRuleBudgets(tenantId)).find((r) => r.ruleId === ruleId);
    return {
      kind: 'rule', mode: ref.mode,
      configured: row?.configured ?? false,
      budgetCents: row?.budgetCents ?? null,
      grantedCents: row?.grantedCents ?? 0n,
      remainingCents: row?.remainingCents ?? null,
      exhausted: row?.exhausted ?? false,
    };
  }

  const camp = await prisma.campaign.findFirst({
    where: { id: ref.campaignId, tenantId },
    select: { budgetCents: true, grantedCents: true },
  });
  const budgetCents = camp?.budgetCents ?? null;
  const grantedCents = camp?.grantedCents ?? 0n;
  const remainingCents = budgetCents === null ? null : budgetCents - grantedCents;
  return {
    kind: 'campaign', mode: ref.mode,
    configured: !!camp,
    budgetCents, grantedCents, remainingCents,
    exhausted: remainingCents !== null && remainingCents <= 0n,
  };
}
