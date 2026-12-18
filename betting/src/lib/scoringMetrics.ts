import 'server-only';
import { prisma } from './prisma';
import { ACCOUNT_CURRENCY } from './money';
import { COST_REASONS } from './tenantReports';
import { windowRange, asOfUtc, daysBetween, dayKeyOf } from './scoringPeriods';
import { patternOf, type MetricInputs } from './scoringSpec';

// 客户评级的**取数层**(PRD docs/prd/2026-09-14-advanced-scoring.md §5)。
//
// ── 为什么不复用 profileMetrics.ts ──────────────────────────────────────────
// 那是**旧画像页的取数层**,它的注册表(`METRIC_KEYS` / `METRIC_META`)直接喂着
// 旧页的指标字典与因子下拉,往里加窗口/指标会改到旧页(`WINDOW_LABEL` 是穷举
// Record,加一个窗口那一页当场 typecheck 红)。PO 定的是「现有的一个字不动」。
//
// ── 什么复用了 ──────────────────────────────────────────────────────────────
// **计算式复用,聚合另写**:
//   · `GGR 贡献 = −(投注 + 派彩)` —— 与 `tenantReports.ts` 的 playerValue 同一个式子;
//   · 营销成本的 reason 白名单直接 import `COST_REASONS`,不抄一份。
// 现有出口都是**终身累计、不带时间窗**(`ledgerByUser` 的注释原文就这么写),
// 而本功能要 `[D−30, D)`,所以聚合必须自己写一份。这份重复已登记在 PRD §10。

const CUR = ACCOUNT_CURRENCY;

/** 一批取多少人。照 `vipRewards` 的 sweep 同一个值。 */
export const SCORING_BATCH = 500;

/**
 * 游标分批遍历一个租户的玩家 id。
 *
 * **不许换成一次性 findMany** —— 十万日活下那是本项目登记在案的规模陷阱
 * (`.claude/rules/change-discipline.md` 的「规模 = 极小」那一行:存量缓,增量不许再犯)。
 * 游标写法与 `vipRewards` 的 `listUsers` 一致(`orderBy id asc` + `skip: 1`)。
 */
export async function eachUserBatch(
  tenantId: string,
  fn: (userIds: string[]) => Promise<void>,
): Promise<number> {
  let cursor: string | undefined;
  let seen = 0;
  for (;;) {
    const batch = await prisma.user.findMany({
      where: { tenantId },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: SCORING_BATCH,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (batch.length === 0) break;
    await fn(batch.map((u) => u.id));
    seen += batch.length;
    if (batch.length < SCORING_BATCH) break;
    cursor = batch[batch.length - 1].id;
  }
  return seen;
}

/**
 * 一个玩家的七项原始值。金额一律最小单位 BigInt。
 *
 * 字段本身定义在纯层的 `MetricInputs` —— 这里只加一个 `userId`。
 * 两处各写一遍的话,加第八项时漏改一边不会报错,只会让那一项永远取不到值。
 */
export interface RawMetrics extends MetricInputs {
  userId: string;
}

interface LedgerRow {
  uid: string;
  dep7: bigint; dep30: bigint; cost30: bigint;
  betpay30: bigint; bal_end: bigint; bal_start: bigint; inflow30: bigint;
}

interface ActivityRow {
  uid: string;
  a0: boolean | null; a1: boolean | null; a2: boolean | null;
  first_bet: Date | null;
}

/**
 * 取一批玩家的原始指标。
 *
 * **按批取,不是一次全租户** —— 调用方用游标每批 500 人(见 `scoringEngine`)。
 * 十万日活下一次性加载全租户是本项目登记在案的规模陷阱
 * (`.claude/rules/change-discipline.md` 的「规模 = 极小」那一行)。
 */
export async function loadRawMetrics(args: {
  tenantId: string;
  /** 截止点 D 所在的日期键(租户时区)。 */
  asOfKey: string;
  tzOffsetMin: number;
  userIds: string[];
}): Promise<Map<string, RawMetrics>> {
  const { tenantId, asOfKey, tzOffsetMin, userIds } = args;
  const out = new Map<string, RawMetrics>();
  if (userIds.length === 0) return out;

  const d = asOfUtc(asOfKey, tzOffsetMin);
  const w0 = windowRange(asOfKey, 'w0', tzOffsetMin);
  const w1 = windowRange(asOfKey, 'w1', tzOffsetMin);
  const w2 = windowRange(asOfKey, 'w2', tzOffsetMin);
  const m30 = windowRange(asOfKey, 'm30', tzOffsetMin);
  const costReasons = Object.keys(COST_REASONS);

  // ── ① 账本:E / D7 / D30 / B 的四个量,一次查询 ──────────────────────────
  //
  // 归属时刻 `attr_at` 对**充值冲正**取原入账那笔的时间,其余取自己的时间。
  // 理由:规格 §3.3 要求「退款关联原订单,**重算原归属窗口**」。
  // 按冲正发生的时刻算的话,上周的充值这周被退,会让**本周充值变成负数** ——
  // 那个数字没有任何业务含义,而它看起来只是「这人这周没充钱」。
  //
  // ⚠️ 每个 join 都带 `tenantId`,包括按 id 关联的那两个。按 id join 在行级上
  // 已经安全,但显式带上是纵深防御:`reference` 是自由文本列,撞到别租户的单 id
  // 不是不可能,而那种错**不会报错**,只会让金额悄悄多一笔。
  const led = await prisma.$queryRaw<LedgerRow[]>`
    WITH attr AS (
      SELECT
        a."userId" AS uid,
        p.amount AS amount,
        j.type::text AS jtype,
        j.metadata->>'reason' AS reason,
        -- 营销小游戏的下注 / 派彩不进价值侧(PRD 2026-09-19-minigames-wheel-chohan §3.9 ①);
        -- 余额两项(bal_end / bal_start)照算,它们是真实余额
        (j.metadata->>'minigame') IS NOT DISTINCT FROM 'true' AS mg,
        j."createdAt" AS at,
        COALESCE(cj."createdAt", j."createdAt") AS attr_at
      FROM "Posting" p
      JOIN "JournalEntry" j ON j.id = p."journalEntryId"
      JOIN "Account" a ON a.id = p."accountId"
      LEFT JOIN "DepositOrder" o
        ON j.type = 'ADJUSTMENT' AND o.id = j.reference AND o."tenantId" = ${tenantId}
      LEFT JOIN "JournalEntry" cj
        ON cj.id = o."creditJournalId" AND cj."tenantId" = ${tenantId}
      WHERE j."tenantId" = ${tenantId}
        AND a.type = 'USER' AND a.currency = ${CUR}
        AND a."userId" = ANY(${userIds})
    )
    SELECT uid,
      COALESCE(SUM(amount) FILTER (
        WHERE (jtype = 'DEPOSIT' OR reason = 'deposit_reversed')
          AND attr_at >= ${w0.gte}::timestamptz AT TIME ZONE 'UTC' AND attr_at < ${w0.lt}::timestamptz AT TIME ZONE 'UTC'), 0)::bigint AS dep7,
      COALESCE(SUM(amount) FILTER (
        WHERE (jtype = 'DEPOSIT' OR reason = 'deposit_reversed')
          AND attr_at >= ${m30.gte}::timestamptz AT TIME ZONE 'UTC' AND attr_at < ${m30.lt}::timestamptz AT TIME ZONE 'UTC'), 0)::bigint AS dep30,
      COALESCE(SUM(amount) FILTER (
        WHERE amount > 0 AND reason = ANY(${costReasons})
          AND at >= ${m30.gte}::timestamptz AT TIME ZONE 'UTC' AND at < ${m30.lt}::timestamptz AT TIME ZONE 'UTC'), 0)::bigint AS cost30,
      COALESCE(SUM(amount) FILTER (
        WHERE jtype IN ('BET', 'PAYOUT') AND NOT mg
          AND at >= ${m30.gte}::timestamptz AT TIME ZONE 'UTC' AND at < ${m30.lt}::timestamptz AT TIME ZONE 'UTC'), 0)::bigint AS betpay30,
      COALESCE(SUM(amount) FILTER (WHERE at < ${d}::timestamptz AT TIME ZONE 'UTC'), 0)::bigint AS bal_end,
      COALESCE(SUM(amount) FILTER (WHERE at < ${m30.gte}::timestamptz AT TIME ZONE 'UTC'), 0)::bigint AS bal_start,
      COALESCE(SUM(amount) FILTER (
        WHERE amount > 0 AND jtype <> 'DEPOSIT' AND NOT mg
          AND at >= ${m30.gte}::timestamptz AT TIME ZONE 'UTC' AND at < ${m30.lt}::timestamptz AT TIME ZONE 'UTC'), 0)::bigint AS inflow30
    FROM attr GROUP BY uid`;

  // ── ② 三个下注来源:活跃模式 + 首次真钱下注 ──────────────────────────────
  //
  // 三源与 `tenantReports.playerValue` 同一组表(自研局 / 六合彩 / 三方下注)。
  // **每周一次即可满足窗口条件** —— 所以用 BOOL_OR 而不是计数:
  // 多玩多下注不该额外加留存分(规格 §3.6)。
  const act = await prisma.$queryRaw<ActivityRow[]>`
    SELECT uid,
      BOOL_OR(t >= ${w0.gte}::timestamptz AT TIME ZONE 'UTC' AND t < ${w0.lt}::timestamptz AT TIME ZONE 'UTC') AS a0,
      BOOL_OR(t >= ${w1.gte}::timestamptz AT TIME ZONE 'UTC' AND t < ${w1.lt}::timestamptz AT TIME ZONE 'UTC') AS a1,
      BOOL_OR(t >= ${w2.gte}::timestamptz AT TIME ZONE 'UTC' AND t < ${w2.lt}::timestamptz AT TIME ZONE 'UTC') AS a2,
      MIN(t) AS first_bet
    FROM (
      SELECT "userId" AS uid, "createdAt" AS t FROM "GameRound"
        WHERE "tenantId" = ${tenantId} AND "userId" = ANY(${userIds})
      UNION ALL
      SELECT "userId", "createdAt" FROM "LotteryBet"
        WHERE "tenantId" = ${tenantId} AND "userId" = ANY(${userIds})
      UNION ALL
      SELECT "userId", "createdAt" FROM "ProviderTransaction"
        WHERE "tenantId" = ${tenantId} AND type = 'BET' AND "userId" = ANY(${userIds})
      UNION ALL
      -- 营销小游戏计入活跃(不计价值,§3.9 ①)
      SELECT "userId", "createdAt" FROM "MiniGameRound"
        WHERE "tenantId" = ${tenantId} AND "userId" = ANY(${userIds})
    ) s
    GROUP BY uid`;

  // ── ③ 待结算提现:那笔钱还是玩家的,要加回余额 ────────────────────────────
  //
  // 我方「申请即冻结」是把钱从 USER 直接过账到 EXTERNAL(`withdrawals.ts`),
  // 所以它已经不在账户余额里了。而规格 §3.4 明写余额要含「尚未结算的真钱冻结余额」——
  // 不加回来的话,**一个申请了提现还没到账的玩家会显得「钱留不住」**,
  // 而他其实一分没花。
  //
  // ⚠️ 已知近似:这里用的是**此刻**仍在途的单,不是 D 时刻在途的单
  // (状态是当前值,查不到历史)。待结算提现通常很近期,偏差有限;已登记在 PRD §10。
  const pending = await prisma.$queryRaw<Array<{ uid: string; held: bigint }>>`
    SELECT "userId" AS uid, COALESCE(SUM(amount), 0)::bigint AS held
    FROM "Transaction"
    WHERE "tenantId" = ${tenantId} AND type = 'WITHDRAWAL'
      AND status IN ('PENDING', 'PROCESSING')
      AND "userId" = ANY(${userIds})
    GROUP BY "userId"`;

  const actBy = new Map(act.map((r) => [r.uid, r]));
  const heldBy = new Map(pending.map((r) => [r.uid, r.held]));
  const ledBy = new Map(led.map((r) => [r.uid, r]));

  for (const userId of userIds) {
    const l = ledBy.get(userId);
    const a = actBy.get(userId);
    const held = heldBy.get(userId) ?? 0n;

    // 平台从该玩家赚 = 投注 − 派彩。从**玩家账户**看投注是负、派彩是正,
    // 所以取负号 —— 与 tenantReports.ts 的 `-(r.bet + r.payout)` 同一个式子。
    const ggr30 = l ? -l.betpay30 : 0n;
    const contribCents = ggr30 - (l?.cost30 ?? 0n);

    const firstBet = a?.first_bet ?? null;
    const relationshipDays = firstBet
      ? daysBetween(dayKeyOf(firstBet, tzOffsetMin), asOfKey)
      : null;

    out.set(userId, {
      userId,
      contribCents,
      deposit7Cents: l?.dep7 ?? 0n,
      deposit30Cents: l?.dep30 ?? 0n,
      balanceEndCents: (l?.bal_end ?? 0n) + held,
      balanceBaseCents: (l?.bal_start ?? 0n) + (l?.dep30 ?? 0n) + (l?.inflow30 ?? 0n),
      pattern: patternOf(a?.a0 === true, a?.a1 === true, a?.a2 === true),
      relationshipDays,
    });
  }

  return out;
}
