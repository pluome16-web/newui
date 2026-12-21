import 'server-only';
import { prisma } from './prisma';
import { reportTzOf } from './reportTz';
import { COST_REASONS } from './tenantReports';
import { METRIC_KEYS, METRIC_META, metricValueKey, type MetricKey, type MetricValue, type MetricWindow } from './profileMetricDefs';
import type { ProfileConfig } from './profileConfig';
import type { UserCtx } from './profileEngine';
import { retentionDays } from './analyticsArchive';
import { withinDataBoundary, windowDaysOf } from './eventFeatureSpec';
import { ACCOUNT_CURRENCY } from './money';
import { LOCKED_GRANT_ROWS } from './promoGrantSql';

// 用户画像 · 指标聚合器实现(契约二的服务端半边;元数据在 profileMetricDefs)。
// **唯一接触业务库的层**:将来切只读副本 = 只换这里的 client;接埋点 = 在这里加一类聚合器。
// 纪律:全部批量签名 (tenantId, userIds, now) → Map<userId, MetricValue>,禁逐人查询
// (单人场景传 [userId])。金额 bigint、比率 bps 整数,无浮点参与金额。
// 时钟口径(PRD §3.3):窗口以 now 回溯、UTC 归日;分数不是幂等锚,禁挪用作发钱周期键。

const CUR = ACCOUNT_CURRENCY;
const DAY_MS = 86_400_000;

function sinceOf(window: MetricWindow, now: Date): Date | null {
  if (window === 'lifetime') return null;
  return new Date(now.getTime() - (window === 'd30' ? 30 : 90) * DAY_MS);
}

type ValueMap = Map<string, MetricValue>;

// ── 账本终身 pivot(一次查询喂四个指标:netDeposit / ggr / withdrawIntensity 的基数)──
interface LedgerRow { uid: string; dep: bigint; wd: bigint; bet: bigint; payout: bigint }
/** `asOf` 是**时点上界**(地基批 4):所有 lifetime 口径都要 `< asOf`,否则
 *  「回算 30 天前的画像」会拿到今天的累计数 —— 那不是历史,是给历史贴了个日期。
 *  底表 append-only,所以加一个上界就等价于「那一刻的样子」,不需要第二套实现。 */
async function ledgerPivot(tenantId: string, userIds: string[], asOf: Date): Promise<Map<string, LedgerRow>> {
  const rows = await prisma.$queryRaw<LedgerRow[]>`
    SELECT a."userId" AS uid,
      COALESCE(SUM(p.amount) FILTER (WHERE j.type = 'DEPOSIT'), 0)::bigint AS dep,
      COALESCE(SUM(p.amount) FILTER (WHERE j.type = 'WITHDRAWAL'), 0)::bigint AS wd,
      COALESCE(SUM(p.amount) FILTER (WHERE j.type = 'BET'), 0)::bigint AS bet,
      COALESCE(SUM(p.amount) FILTER (WHERE j.type = 'PAYOUT'), 0)::bigint AS payout
    FROM "Posting" p
    JOIN "JournalEntry" j ON j.id = p."journalEntryId"
    JOIN "Account" a ON a.id = p."accountId"
    WHERE j."tenantId" = ${tenantId} AND a.type = 'USER' AND a.currency = ${CUR}
      AND a."userId" = ANY(${userIds}) AND j."createdAt" < ${asOf}::timestamptz AT TIME ZONE 'UTC'
      -- 营销小游戏的下注 / 派彩不进价值侧(PRD 2026-09-19-minigames-wheel-chohan §3.9 ①)
      AND (j.metadata->>'minigame') IS DISTINCT FROM 'true'
    GROUP BY a."userId"`;
  return new Map(rows.map((r) => [r.uid, r]));
}

// ── 三源投注活动(context 与 activeDays/recencyDays 共用)────────────────────────
interface BetActivityRow { uid: string; last_bet: Date | null; d30: number; recent: number; prev: number }
/** `now` 同时是窗口起点的基准**和时点上界** —— 回算时不能把 asOf 之后的注算进来。
 *
 *  「活跃天数」按**租户时区**数日历日(2026-08-12,ADR-42 批一)。原来是
 *  `date_trunc('day', t AT TIME ZONE 'UTC')` —— UTC 的一天。UTC+8 租户下,
 *  玩家在本地 00:00–08:00 投的注会被算进**前一天**,于是"连续活跃 N 天"少数一天、
 *  「衰退中」的判定提前触发,而画像分是发定向活动的依据。 */
async function betActivity(tenantId: string, userIds: string[], now: Date, declineWindow: number, tzOffsetMin: number): Promise<Map<string, BetActivityRow>> {
  const since30 = new Date(now.getTime() - 30 * DAY_MS);
  const sinceRecent = new Date(now.getTime() - declineWindow * DAY_MS);
  const sincePrev = new Date(now.getTime() - 2 * declineWindow * DAY_MS);
  const rows = await prisma.$queryRaw<BetActivityRow[]>`
    WITH bets AS (
      SELECT "userId" AS uid, "createdAt" AS t FROM "GameRound" WHERE "tenantId" = ${tenantId} AND "userId" = ANY(${userIds})
      UNION ALL SELECT "userId", "createdAt" FROM "LotteryBet" WHERE "tenantId" = ${tenantId} AND "userId" = ANY(${userIds})
      UNION ALL SELECT "userId", "createdAt" FROM "ProviderTransaction" WHERE "tenantId" = ${tenantId} AND type = 'BET' AND "userId" = ANY(${userIds})
      -- 营销小游戏:不计价值,但玩了就算活跃,否则只玩小游戏的人被判「流失」、白拿挽留奖金(§3.9 ①)
      UNION ALL SELECT "userId", "createdAt" FROM "MiniGameRound" WHERE "tenantId" = ${tenantId} AND "userId" = ANY(${userIds})
    )
    SELECT uid, MAX(t) AS last_bet,
      COUNT(DISTINCT date_trunc('day', t + (${tzOffsetMin} * INTERVAL '1 minute'))) FILTER (WHERE t >= ${since30}::timestamptz AT TIME ZONE 'UTC')::int AS d30,
      COUNT(DISTINCT date_trunc('day', t + (${tzOffsetMin} * INTERVAL '1 minute'))) FILTER (WHERE t >= ${sinceRecent}::timestamptz AT TIME ZONE 'UTC')::int AS recent,
      COUNT(DISTINCT date_trunc('day', t + (${tzOffsetMin} * INTERVAL '1 minute'))) FILTER (WHERE t >= ${sincePrev}::timestamptz AT TIME ZONE 'UTC' AND t < ${sinceRecent}::timestamptz AT TIME ZONE 'UTC')::int AS prev
    FROM bets WHERE t < ${now}::timestamptz AT TIME ZONE 'UTC' GROUP BY uid`;
  return new Map(rows.map((r) => [r.uid, r]));
}

// ── 用户上下文(引擎的 UserCtx;刷新 job 与抽屉 360 共用)───────────────────────
export async function loadProfileContext(
  tenantId: string, userIds: string[], cfg: ProfileConfig, now: Date,
): Promise<Map<string, UserCtx>> {
  if (userIds.length === 0) return new Map();
  const [users, act, led] = await Promise.all([
    prisma.user.findMany({ where: { tenantId, id: { in: userIds } }, select: { id: true, createdAt: true } }),
    betActivity(tenantId, userIds, now, cfg.lifecycle.declineWindow, await reportTzOf(tenantId)),
    ledgerPivot(tenantId, userIds, now),
  ]);
  const out = new Map<string, UserCtx>();
  for (const u of users) {
    const a = act.get(u.id);
    const lastBet = a?.last_bet ?? null;
    out.set(u.id, {
      tenureDays: Math.floor((now.getTime() - u.createdAt.getTime()) / DAY_MS),
      everDeposited: (led.get(u.id)?.dep ?? 0n) > 0n,
      everBet: lastBet != null,
      daysSinceLastBet: lastBet ? Math.floor((now.getTime() - lastBet.getTime()) / DAY_MS) : null,
      activeDaysRecent: a?.recent ?? 0,
      activeDaysPrev: a?.prev ?? 0,
      activeDays30: a?.d30 ?? 0,
    });
  }
  return out;
}

// ── 各指标批量实现 ─────────────────────────────────────────────────────────────
const bps = (num: bigint, den: bigint): number => (den > 0n ? Number((num * 10000n) / den) : 0);

/** `now` 兼作时点上界:回算历史画像时,asOf 之后发的奖金不能算进来。 */
async function bonusMetrics(tenantId: string, userIds: string[], now: Date): Promise<{
  completion: ValueMap; redeposit: ValueMap; dependency: ValueMap;
}> {
  const cutoff14 = new Date(now.getTime() - 14 * DAY_MS);
  // 终态奖金 + 完成数;复充分母剔除发放不满 14 天的奖金(删失偏差,PRD §3.2)。
  // 完成率与复充只数**锁定奖金**:周期结算现金档写的占位 BonusGrant(sourceType='cashback'、COMPLETED,
  // 只当幂等锚)不是锁定奖金 —— 算进来会抬高完成率、帮小样本玩家越过「≥3 笔终态」门槛、并进复充分母。
  // 行判定只用共享的 `LOCKED_GRANT_ROWS`(要求别名 g;口径同 X2 / D-688,只许一份)。2026-12-20 X3。
  // 营销依赖度(下方第三条)读账本到账,现金真到手,**不**带这条判定。
  const [grants, redep, marketing, dep] = await Promise.all([
    prisma.$queryRaw<Array<{ uid: string; total: number; terminal: number; completed: number }>>`
      SELECT g."userId" AS uid, COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE g.status IN ('COMPLETED', 'EXPIRED', 'CANCELLED'))::int AS terminal,
        COUNT(*) FILTER (WHERE g.status = 'COMPLETED')::int AS completed
      FROM "BonusGrant" g WHERE g."tenantId" = ${tenantId} AND g.currency = ${CUR} AND g."userId" = ANY(${userIds})
        AND g."createdAt" < ${now}::timestamptz AT TIME ZONE 'UTC'
        AND ${LOCKED_GRANT_ROWS}
      GROUP BY 1`,
    prisma.$queryRaw<Array<{ uid: string; denom: number; hit: number }>>`
      SELECT g."userId" AS uid, COUNT(*)::int AS denom,
        COUNT(*) FILTER (WHERE EXISTS (
          SELECT 1 FROM "DepositOrder" d
          WHERE d."tenantId" = ${tenantId} AND d."userId" = g."userId" AND d.status = 'CREDITED'
            AND d."createdAt" > g."createdAt" AND d."createdAt" <= g."createdAt" + interval '14 day'
            AND d."createdAt" < ${now}::timestamptz AT TIME ZONE 'UTC'
        ))::int AS hit
      FROM "BonusGrant" g
      WHERE g."tenantId" = ${tenantId} AND g.currency = ${CUR} AND g."userId" = ANY(${userIds})
        AND g."createdAt" <= ${cutoff14}::timestamptz AT TIME ZONE 'UTC'
        AND ${LOCKED_GRANT_ROWS}
      GROUP BY 1`,
    // 营销到手 = 账本 USER 侧到账、reason 属营销成本口径(与报表资金桥同源,COST_REASONS 单一事实源)。
    prisma.$queryRaw<Array<{ uid: string; total: bigint }>>`
      SELECT a."userId" AS uid, COALESCE(SUM(p.amount), 0)::bigint AS total
      FROM "Posting" p
      JOIN "JournalEntry" j ON j.id = p."journalEntryId"
      JOIN "Account" a ON a.id = p."accountId"
      WHERE j."tenantId" = ${tenantId} AND a.type = 'USER' AND a.currency = ${CUR}
        AND a."userId" = ANY(${userIds}) AND p.amount > 0
        AND j.metadata->>'reason' = ANY(${Object.keys(COST_REASONS)})
        AND j."createdAt" < ${now}::timestamptz AT TIME ZONE 'UTC'
      GROUP BY 1`,
    prisma.depositOrder.groupBy({
      by: ['userId'], where: { tenantId, userId: { in: userIds }, status: 'CREDITED', createdAt: { lt: now } }, _sum: { creditedUsdCents: true },
    }),
  ]);
  const grantBy = new Map(grants.map((r) => [r.uid, r]));
  const redepBy = new Map(redep.map((r) => [r.uid, r]));
  const mktBy = new Map(marketing.map((r) => [r.uid, r.total]));
  const depBy = new Map(dep.map((r) => [r.userId, r._sum.creditedUsdCents ?? 0n]));

  const completion: ValueMap = new Map();
  const redeposit: ValueMap = new Map();
  const dependency: ValueMap = new Map();
  for (const uid of userIds) {
    const g = grantBy.get(uid);
    if (!g || g.total === 0) {
      completion.set(uid, { noData: true }); redeposit.set(uid, { noData: true }); dependency.set(uid, { noData: true });
      continue;
    }
    // 小样本门槛(PRD §3.3):终态 < 3 笔 → 整轴"数据不足",三个成分一致返回,不出误导分。
    if (g.terminal < 3) {
      completion.set(uid, { insufficient: true }); redeposit.set(uid, { insufficient: true }); dependency.set(uid, { insufficient: true });
      continue;
    }
    completion.set(uid, { v: g.terminal > 0 ? Math.floor((g.completed * 10000) / g.terminal) : 0 });
    const r = redepBy.get(uid);
    redeposit.set(uid, r && r.denom > 0 ? { v: Math.floor((r.hit * 10000) / r.denom) } : { noData: true });
    const mkt = mktBy.get(uid) ?? 0n;
    const depSum = depBy.get(uid) ?? 0n;
    dependency.set(uid, { v: bps(mkt, depSum + mkt) });
  }
  return { completion, redeposit, dependency };
}

/** 需要的 (metric, window) 组合一次性加载;底层查询按数据源去重(账本 pivot 等只跑一次)。 */
export async function loadMetricValues(
  tenantId: string, userIds: string[], refs: Array<{ metric: MetricKey; window: MetricWindow }>,
  cfg: ProfileConfig, now: Date,
): Promise<Map<string, ValueMap>> {
  const byKey = new Map<string, ValueMap>(); // metricValueKey → uid → value
  if (userIds.length === 0) return byKey;
  const need = new Set(refs.map((r) => metricValueKey(r.metric, r.window)));
  const has = (m: MetricKey) => [...need].some((k) => k.startsWith(`${m}:`));

  const jobs: Promise<void>[] = [];

  if (has('netDeposit') || has('ggr') || has('withdrawIntensity') || has('balanceRatio')) {
    jobs.push((async () => {
      const led = await ledgerPivot(tenantId, userIds, now);
      // **余额没有历史**:Account.balance 是现值。回算时用 Posting 求和到 asOf 还原
      // 那一刻的余额(账本 append-only,求和 = 当时余额)。asOf=now 时两者等价,
      // 但仍走求和这一条路 —— **同一套实现,不留第二条**(两套口径必然静默分叉)。
      const balRows = has('balanceRatio')
        ? await prisma.$queryRaw<Array<{ uid: string; bal: bigint }>>`
            SELECT a."userId" AS uid, COALESCE(SUM(p.amount), 0)::bigint AS bal
            FROM "Posting" p
            JOIN "JournalEntry" j ON j.id = p."journalEntryId"
            JOIN "Account" a ON a.id = p."accountId"
            WHERE j."tenantId" = ${tenantId} AND a.type = 'USER' AND a.currency = ${CUR}
              AND a."userId" = ANY(${userIds}) AND j."createdAt" < ${now}::timestamptz AT TIME ZONE 'UTC'
            GROUP BY 1`
        : [];
      const balBy = new Map(balRows.map((b) => [b.uid, b.bal]));
      for (const uid of userIds) {
        const r = led.get(uid);
        const dep = r?.dep ?? 0n;
        if (need.has('netDeposit:lifetime')) {
          setVal(byKey, 'netDeposit:lifetime', uid, r ? { v: r.dep + r.wd } : { v: 0n });
        }
        if (need.has('ggr:lifetime')) {
          // 玩家净赢 → 负数;引擎 linearCap 对 ≤0 记 0 分(不扣分,PRD §3.2)。
          setVal(byKey, 'ggr:lifetime', uid, r ? { v: -(r.bet + r.payout) } : { v: 0n });
        }
        if (need.has('withdrawIntensity:lifetime')) {
          setVal(byKey, 'withdrawIntensity:lifetime', uid, dep > 0n ? { v: bps(-(r!.wd), dep) } : { noData: true });
        }
        if (need.has('balanceRatio:lifetime')) {
          setVal(byKey, 'balanceRatio:lifetime', uid, dep > 0n ? { v: bps(balBy.get(uid) ?? 0n, dep) } : { noData: true });
        }
      }
    })());
  }

  for (const window of ['d30', 'd90'] as const) {
    if (need.has(`turnover:${window}`)) {
      jobs.push((async () => {
        const since = sinceOf(window, now)!;
        const rows = await prisma.$queryRaw<Array<{ uid: string; bet: bigint }>>`
          SELECT a."userId" AS uid, COALESCE(SUM(-p.amount), 0)::bigint AS bet
          FROM "Posting" p
          JOIN "JournalEntry" j ON j.id = p."journalEntryId"
          JOIN "Account" a ON a.id = p."accountId"
          WHERE j."tenantId" = ${tenantId} AND j.type = 'BET' AND j."createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND j."createdAt" < ${now}::timestamptz AT TIME ZONE 'UTC'
            AND a.type = 'USER' AND a.currency = ${CUR} AND a."userId" = ANY(${userIds})
            AND (j.metadata->>'minigame') IS DISTINCT FROM 'true' -- 小游戏流水不进价值侧(§3.9 ①)
          GROUP BY 1`;
        const by = new Map(rows.map((r) => [r.uid, r.bet]));
        for (const uid of userIds) setVal(byKey, `turnover:${window}`, uid, { v: by.get(uid) ?? 0n });
      })());
    }
  }

  // ── 行为特征(事件仓一期 2026-08-04):唯一一批数据源是事件流的指标 ──────────────
  //
  // 与上面所有指标的**根本差别**:账本/注单/奖金的底表只增不删,窗口再长也查得到;
  // 而事件流的 telemetry 行**超过保留期会被归档删除**。对删掉的区间做 COUNT 得 0,
  // 与「他确实没做过」不可分辨 —— 所以每个 (指标 × 窗口) 取数前先过数据边界判定,
  // 越界一律 `{noData:true}`,**绝不落 0**(判定在 eventFeatureSpec,可单测)。
  if (has('loginCount') || has('visitCount') || has('gameLaunchCount')) {
    jobs.push((async () => {
      const retention = retentionDays();
      // `now` 是**算的那一刻**(回算时是过去某天);保留期却是从**真实当下**往回算的。
      // 两者混用会让「回算到半年前的 30 天窗口」被判成数据完整 —— 而那段早被删光了。
      const realNow = new Date();

      /** 一个 (指标 × 窗口) 的取数:先判边界,过不了就整批 noData。 */
      const load = async (
        metric: MetricKey, window: MetricWindow,
        run: (since: Date) => Promise<Map<string, number>>,
      ) => {
        const key = metricValueKey(metric, window);
        if (!need.has(key)) return;
        const windowDays = windowDaysOf(window);
        const from = METRIC_META[metric].availableFrom;
        const verdict = windowDays == null
          ? { ok: false as const, reason: '行为特征都是窗口型,不支持 lifetime' }
          : withinDataBoundary({
              windowDays, retentionDays: retention, asOf: now, now: realNow,
              availableFrom: from ? new Date(`${from}T00:00:00.000Z`) : null,
            });
        if (!verdict.ok) {
          // **整批数据不足,不是 0** —— 界面上会显示「—」,与既有 noData 同一渲染。
          for (const uid of userIds) setVal(byKey, key, uid, { noData: true });
          return;
        }
        const by = await run(sinceOf(window, now)!);
        for (const uid of userIds) setVal(byKey, key, uid, { v: by.get(uid) ?? 0 });
      };

      /** 按事件型数条数(批量一次 groupBy,不逐人查)。 */
      const countByType = (type: string) => async (since: Date) => {
        const rows = await prisma.analyticsEvent.groupBy({
          by: ['userId'],
          where: { tenantId, userId: { in: userIds }, type, occurredAt: { gte: since, lt: now } },
          _count: { _all: true },
        });
        return new Map(rows.filter((r) => r.userId).map((r) => [r.userId as string, r._count._all]));
      };

      await Promise.all([
        load('loginCount', 'd30', countByType('user.login')),
        load('loginCount', 'd90', countByType('user.login')),
        load('gameLaunchCount', 'd30', countByType('game.launched')),
        // 访问次数 = 去重访问标识数。**跨所有带访问标识的事件型去重**:
        // 一次访问里发生过任何一件事,这次访问就算数;只数页面浏览会漏掉
        // 「直接落在充值页并提交」这类只有一个动作的访问。
        load('visitCount', 'd30', async (since) => {
          const rows = await prisma.$queryRaw<Array<{ uid: string; n: bigint }>>`
            SELECT "userId" AS uid, COUNT(DISTINCT "visitId") AS n
            FROM "AnalyticsEvent"
            WHERE "tenantId" = ${tenantId} AND "userId" = ANY(${userIds})
              AND "occurredAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND "occurredAt" < ${now}::timestamptz AT TIME ZONE 'UTC'
              AND "visitId" IS NOT NULL
            GROUP BY 1`;
          return new Map(rows.map((r) => [r.uid, Number(r.n)]));
        }),
      ]);
    })());
  }

  if (has('activeDays') || has('recencyDays')) {
    jobs.push((async () => {
      const act = await betActivity(tenantId, userIds, now, cfg.lifecycle.declineWindow, await reportTzOf(tenantId));
      for (const uid of userIds) {
        const a = act.get(uid);
        if (need.has('activeDays:d30')) setVal(byKey, 'activeDays:d30', uid, { v: a?.d30 ?? 0 });
        if (need.has('recencyDays:lifetime')) {
          setVal(byKey, 'recencyDays:lifetime', uid, a?.last_bet
            ? { v: Math.floor((now.getTime() - a.last_bet.getTime()) / DAY_MS) }
            : { noData: true });
        }
      }
    })());
  }

  if (has('bonusCompletion') || has('bonusRedeposit') || has('bonusDependency')) {
    jobs.push((async () => {
      const b = await bonusMetrics(tenantId, userIds, now);
      for (const uid of userIds) {
        if (need.has('bonusCompletion:lifetime')) setVal(byKey, 'bonusCompletion:lifetime', uid, b.completion.get(uid)!);
        if (need.has('bonusRedeposit:lifetime')) setVal(byKey, 'bonusRedeposit:lifetime', uid, b.redeposit.get(uid)!);
        if (need.has('bonusDependency:lifetime')) setVal(byKey, 'bonusDependency:lifetime', uid, b.dependency.get(uid)!);
      }
    })());
  }

  if (need.has('withdrawCount:d90')) {
    jobs.push((async () => {
      const since = sinceOf('d90', now)!;
      const rows = await prisma.transaction.groupBy({
        by: ['userId'], where: { tenantId, userId: { in: userIds }, type: 'WITHDRAWAL', createdAt: { gte: since, lt: now } }, _count: true,
      });
      const by = new Map(rows.map((r) => [r.userId, r._count]));
      for (const uid of userIds) setVal(byKey, 'withdrawCount:d90', uid, { v: by.get(uid) ?? 0 });
    })());
  }

  if (need.has('depositCount:d90')) {
    jobs.push((async () => {
      const since = sinceOf('d90', now)!;
      const rows = await prisma.depositOrder.groupBy({
        by: ['userId'], where: { tenantId, userId: { in: userIds }, status: 'CREDITED', createdAt: { gte: since, lt: now } }, _count: true,
      });
      const by = new Map(rows.map((r) => [r.userId, r._count]));
      for (const uid of userIds) setVal(byKey, 'depositCount:d90', uid, { v: by.get(uid) ?? 0 });
    })());
  }

  if (need.has('tenureDays:lifetime')) {
    jobs.push((async () => {
      const users = await prisma.user.findMany({ where: { tenantId, id: { in: userIds } }, select: { id: true, createdAt: true } });
      for (const u of users) setVal(byKey, 'tenureDays:lifetime', u.id, { v: Math.floor((now.getTime() - u.createdAt.getTime()) / DAY_MS) });
    })());
  }

  if (need.has('geoTier:lifetime')) {
    jobs.push((async () => {
      // 市场分层取**注册地**(`country`),不是最近登录地 —— 语义是「这个账号从哪个市场来的」,
      // 不该因为玩家出差或换 VPN 就换一个价值档。
      const users = await prisma.user.findMany({
        where: { tenantId, id: { in: userIds } }, select: { id: true, country: true },
      });
      for (const u of users) {
        // **识别不出国家 → noData,不是 0 分**:没认出来是我方的问题,不该由玩家的分数承担。
        setVal(byKey, 'geoTier:lifetime', u.id, u.country ? { cat: u.country } : { noData: true });
      }
    })());
  }

  await Promise.all(jobs);
  // 转置:uid → (metric:window → value),引擎按用户消费。
  const byUser = new Map<string, ValueMap>();
  for (const uid of userIds) byUser.set(uid, new Map());
  for (const [key, m] of byKey) for (const [uid, v] of m) byUser.get(uid)?.set(key, v);
  return byUser;
}

function setVal(byKey: Map<string, ValueMap>, key: string, uid: string, v: MetricValue) {
  let m = byKey.get(key);
  if (!m) { m = new Map(); byKey.set(key, m); }
  m.set(uid, v);
}

/** 配置里所有启用维度引用的 (metric, window) 去重清单 —— 刷新 job 与 360 都从这里取需求。 */
/** 注册表声明的**全部** (指标, 窗口) 组合(地基批 4)。
 *  快照存全量而不是「当前配置引用到的那些」—— 后者会让特征集合随配置漂移,
 *  历史行之间不再可比,而那正是存快照要解决的问题。 */
export function allMetricRefs(): Array<{ metric: MetricKey; window: MetricWindow }> {
  const out: Array<{ metric: MetricKey; window: MetricWindow }> = [];
  for (const k of METRIC_KEYS) for (const w of METRIC_META[k].windows) out.push({ metric: k, window: w });
  return out;
}

export function metricRefsOf(cfg: ProfileConfig, dims?: Array<keyof ProfileConfig['dimensions']>): Array<{ metric: MetricKey; window: MetricWindow }> {
  const keys = dims ?? (Object.keys(cfg.dimensions) as Array<keyof ProfileConfig['dimensions']>);
  const seen = new Set<string>();
  const out: Array<{ metric: MetricKey; window: MetricWindow }> = [];
  for (const k of keys) {
    const dim = cfg.dimensions[k];
    if (!dim.enabled) continue;
    for (const f of dim.factors) {
      const key = metricValueKey(f.metric, f.window);
      if (!seen.has(key)) { seen.add(key); out.push({ metric: f.metric, window: f.window }); }
    }
  }
  return out;
}
