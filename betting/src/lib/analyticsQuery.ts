import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import type { EventType } from './eventTypes';
import { LAUNCH_FAILURE_REASON_LABELS, launchFailureBreakdown, type LaunchFailureBreakdown } from './launchFailureSpec';
import {
  FUNNEL_STEPS, MAX_COHORT, RETURN_WINDOW, DEFAULT_BEHAVIOR_TYPES,
  dayKeyInTz, dayKeysInWindow, splitByMaturity, eventLabel,
  registeredLabel,
} from './analyticsSpec';

// 埋点查询面的**查询层**(PRD 2026-08-02-analytics-query)。口径全部来自 `analyticsSpec.ts`,
// 本文件只负责"怎么把数据取出来",不重新定义任何口径。
//
// ── 每个查询都必须带租户作用域,没有例外 ────────────────────────────────────
// 本文件的每个导出函数第一个参数都是 `tenantId`,不接受"可选租户"。
// 想跨租户就在调用方按租户循环(见 `funnelByTenant`)—— 而不是把 where 里的
// tenantId 拿掉,那是多租户铁律里最容易被"顺手优化"掉的一条。

// ── 漏斗 ──────────────────────────────────────────────────────────────────

export interface FunnelStepResult {
  key: string;
  label: string;
  note?: string;
  users: number;
  /** 相对上一步的转化率(0–1);第一步为 null。 */
  fromPrev: number | null;
  /** 未到观察期、**不计入本步分母**的人数(口径⑪)。界面必须显示它。 */
  immatureExcluded?: number;
}

export interface FunnelResult {
  cohort: number;
  steps: FunnelStepResult[];
  /** 队列超上限时为 true,此时 steps 为空 —— 界面提示缩小时间窗,而不是转圈。 */
  tooLarge: boolean;
}

/**
 * 漏斗。**算法是"先定队列再逐步收窄"**,不是"全表按 userId 求各类型最小值"。
 *
 * 后者会随数据量线性变慢,最后没人敢点这个页面;前者每一步都被队列尺寸夹住,
 * 且走 `[tenantId, userId, type, occurredAt]` 这条既有复合索引 —— 不加新索引。
 */
export async function funnel(
  tenantId: string, days: number, now = new Date(),
): Promise<FunnelResult> {
  const since = new Date(now.getTime() - days * 86_400_000);

  // ① 队列:窗口内注册的人。**有界** —— 一个时间窗的注册量,不是全体历史用户。
  const regs = await prisma.analyticsEvent.findMany({
    where: { tenantId, type: 'user.registered', occurredAt: { gte: since }, userId: { not: null } },
    select: { userId: true, occurredAt: true },
    orderBy: { occurredAt: 'asc' },
    take: MAX_COHORT + 1,
  });
  if (regs.length > MAX_COHORT) return { cohort: regs.length, steps: [], tooLarge: true };

  // 同一个人只该有一条注册事件,但取最早的更稳(重放/补漏都不会让队列长出重复项)
  const registeredAt = new Map<string, Date>();
  for (const r of regs) {
    const id = r.userId!;
    if (!registeredAt.has(id)) registeredAt.set(id, r.occurredAt);
  }
  const cohortIds = [...registeredAt.keys()];

  const steps: FunnelStepResult[] = [];
  let prev = cohortIds.length;

  for (const spec of FUNNEL_STEPS) {
    if (spec.key === 'registered') {
      steps.push({ key: spec.key, label: spec.label, note: spec.note, users: cohortIds.length, fromPrev: null });
      continue;
    }

    // 观察期:只统计注册满 N 天的人(口径⑪)。**未成熟的人数要报出来**,
    // 否则分母悄悄变小,回访率读出来是个假的低值。
    const pool = spec.maturityDays
      ? splitByMaturity(cohortIds.map((id) => ({ id, registeredAt: registeredAt.get(id)! })), now, spec.maturityDays)
      : { mature: cohortIds.map((id) => ({ id, registeredAt: registeredAt.get(id)! })), immatureCount: 0 };
    const poolIds = pool.mature.map((p) => p.id);

    let hit = 0;
    if (poolIds.length > 0) {
      if (spec.key === 'returned7d') {
        hit = await countReturned(tenantId, pool.mature);
      } else {
        hit = await countReached(tenantId, poolIds, registeredAt, spec.types);
      }
    }

    // **成熟队列为空时不给转化率**(2026-08-02 实机抓到)。
    // 那种情况下算出来必然是 0%,而界面会把它标成红色 —— 读起来像"回访率崩了",
    // 真相只是"这批人还没到 7 天"。**一个看起来是事实的错数字,比没有这个数字糟得多。**
    const noneMature = spec.maturityDays != null && poolIds.length === 0;
    steps.push({
      key: spec.key, label: spec.label, note: spec.note, users: hit,
      fromPrev: noneMature || prev <= 0 ? null : hit / prev,
      ...(pool.immatureCount > 0 ? { immatureExcluded: pool.immatureCount } : {}),
    });
    prev = hit;
  }

  return { cohort: cohortIds.length, steps, tooLarge: false };
}

/** 这批人里,有多少人在**各自注册之后**发生过给定类型的事件。 */
async function countReached(
  tenantId: string, ids: string[], registeredAt: Map<string, Date>, types: readonly EventType[],
): Promise<number> {
  const rows = await prisma.analyticsEvent.groupBy({
    by: ['userId'],
    where: { tenantId, userId: { in: ids }, type: { in: types as EventType[] } },
    _min: { occurredAt: true },
  });
  // 在 JS 里比"是否晚于本人注册时刻" —— 这个比较是**逐人不同的阈值**,SQL 里写要 join 一张临时表,
  // 而队列已经被 MAX_COHORT 夹住了,不值得为此复杂化。
  let n = 0;
  for (const r of rows) {
    const uid = r.userId;
    const first = r._min.occurredAt;
    if (!uid || !first) continue;
    const reg = registeredAt.get(uid);
    if (reg && first.getTime() >= reg.getTime()) n++;
  }
  return n;
}

/** 回访:在 `(注册+24h, 注册+7天]` 内有**任一**事件。窗口边界见 `RETURN_WINDOW`。 */
async function countReturned(
  tenantId: string, pool: Array<{ id: string; registeredAt: Date }>,
): Promise<number> {
  const ids = pool.map((p) => p.id);
  // 一次取回这批人在整个可能窗口内的事件时刻(最小/最大不够 —— 要判"落没落进区间")。
  // 用 groupBy 拿不到"区间内是否存在",所以按人分组取该区间内的计数。
  const earliest = new Date(Math.min(...pool.map((p) => p.registeredAt.getTime())) + RETURN_WINDOW.fromMs);
  const latest = new Date(Math.max(...pool.map((p) => p.registeredAt.getTime())) + RETURN_WINDOW.toMs);
  const rows = await prisma.analyticsEvent.findMany({
    where: {
      tenantId, userId: { in: ids },
      occurredAt: { gt: earliest, lte: latest },
      type: { not: 'user.registered' }, // 注册事件本身不算"回访"
    },
    select: { userId: true, occurredAt: true },
  });
  const regBy = new Map(pool.map((p) => [p.id, p.registeredAt.getTime()]));
  const returned = new Set<string>();
  for (const r of rows) {
    if (!r.userId) continue;
    const reg = regBy.get(r.userId);
    if (reg === undefined) continue;
    const dt = r.occurredAt.getTime() - reg;
    if (dt > RETURN_WINDOW.fromMs && dt <= RETURN_WINDOW.toMs) returned.add(r.userId);
  }
  return returned.size;
}

/**
 * 平台跨租户:**按租户分行对比**,不是把所有人混成一个漏斗(口径⑬)。
 * 混算会把不同租户的转化率平均掉,得出一个谁也用不上的数。
 */
export async function funnelByTenant(
  tenantIds: string[], days: number, now = new Date(),
): Promise<Array<{ tenantId: string; result: FunnelResult }>> {
  const out: Array<{ tenantId: string; result: FunnelResult }> = [];
  for (const id of tenantIds) out.push({ tenantId: id, result: await funnel(id, days, now) });
  return out;
}

// ── 行为概览 ──────────────────────────────────────────────────────────────

export interface OverviewResult {
  /** 每日活跃**访问**人数(有任一事件即算 —— 与报表页「活跃玩家」口径不同,后者要求有下注)。 */
  dailyActive: Array<{ day: string; users: number }>;
  topPages: Array<{ path: string; views: number }>;
  topGames: Array<{ game: string; launches: number }>;
  /** 在线时长(分钟)= 心跳数 × 5,按人汇总后分桶。 */
  onlineBuckets: Array<{ label: string; users: number }>;
  totalEvents: number;
  /** 三方游戏启动失败 · 按原因占比(盘点 #16)。口径见 `launchFailureSpec.launchFailureBreakdown`。 */
  launchFailures: LaunchFailureBreakdown;
}

export async function overview(
  tenantId: string, days: number, tzOffsetMin: number, now = new Date(),
): Promise<OverviewResult> {
  const since = new Date(now.getTime() - days * 86_400_000);
  const at = { gte: since };

  // **每个 where 都把 `tenantId` 写出来,不用 `...base` 展开。**
  // 不是啰嗦:租户作用域是本项目的铁律,而展开之后**守卫看不穿**
  // (源码守卫分不出 `...base` 里到底有没有 tenantId ——「字符串还在,指的东西变了」②ˣ);
  // 更实际的风险是将来有人改了那个 base 常量,五处查询一起失去作用域而没有任何东西会红。
  // ── 三个聚合下推到 SQL(2026-09-02 盘点 #1)────────────────────────────────
  //
  // 这三个查询原来都是**无上限的 `findMany`**:把窗口内的行整批拉回 Node,再在 JS 里
  // 分桶/计数/排序。其中第一个连事件型都不筛 —— 它要的只是「每天有几个人活跃」,
  // 却把窗口内**每一行**都拉了回来。
  //
  // 现在没事(整张表 5 千行),而心跳 + 页面浏览占 87%,按 10 万日活约 **300 万行/天**:
  // 默认 7 天窗 = 2000 万行进内存,时间窗上限 90 天 = 2.7 亿行。表现是这一页打不开,
  // 而内存压力落在**整个 Node 进程**上 —— 一个租户开分析页可能拖垮所有租户的玩家端。
  //
  // 同一个文件里漏斗有 `MAX_COHORT` 上限并会显式返回「队列过大」、明细流有 take/skip 上限,
  // **只有这一处漏了** —— 所以这不是"当初没想过规模",是这一处掉队了。
  //
  // ⚠️ **日界口径一个字没变**:原注释说「不能用 SQL 的 date_trunc —— 那是 UTC 日」,
  // 那句话对**裸** `date_trunc` 成立;加上租户时区偏移之后就成立了,而且与
  // `dayKeyInTz` 是同一个换算(先加偏移再截日)。窗口补零仍在 JS 里做
  // (SQL 只回答"有数据的那几天",没数据的那天要补 0,否则曲线会断在中间)。
  // ⚠️ 下面三条 raw 的时间边界都要写 `::timestamptz AT TIME ZONE 'UTC'` ——
  // 裸绑一个 JS Date 进 `$queryRaw` 会**整整偏 8 小时**,而且不报错
  // (`test/reportTz.test.ts` 钉着,这次改造当场被它抓到)。
  const tzMin = Math.trunc(tzOffsetMin);
  const [daily, pages, games, beats, total, launchFailures] = await Promise.all([
    // 每日活跃人数:按**租户时区**的自然日分桶,SQL 里去重计数。
    prisma.$queryRaw<{ day: string; users: bigint }[]>`
      SELECT to_char("occurredAt" + ${tzMin} * interval '1 minute', 'YYYY-MM-DD') AS day,
             count(DISTINCT "userId") AS users
      FROM "AnalyticsEvent"
      WHERE "tenantId" = ${tenantId} AND "occurredAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND "userId" IS NOT NULL
      GROUP BY 1`,
    // 热门页面 / 游戏:`payload->>'x'` 分组取前 10,不再把整段 payload 拉回来。
    // ⚠️ **并列必须有次级排序键**:`ORDER BY n DESC` 对计数相同的行没有定序,
    // 同一份数据刷新两次顺序就会变 —— 运营会以为排名真的动了。
    // 改造时实测到这一点:计数与旧口径完全一致,只有并列项的先后不同。
    prisma.$queryRaw<{ k: string; n: bigint }[]>`
      SELECT payload->>'path' AS k, count(*) AS n
      FROM "AnalyticsEvent"
      WHERE "tenantId" = ${tenantId} AND "occurredAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND type = 'page.viewed'
        AND payload->>'path' IS NOT NULL
      GROUP BY 1 ORDER BY n DESC, k ASC LIMIT 10`,
    prisma.$queryRaw<{ k: string; n: bigint }[]>`
      SELECT payload->>'game' AS k, count(*) AS n
      FROM "AnalyticsEvent"
      WHERE "tenantId" = ${tenantId} AND "occurredAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND type = 'game.launched'
        AND payload->>'game' IS NOT NULL
      GROUP BY 1 ORDER BY n DESC, k ASC LIMIT 10`,
    // 这一个本来就是 groupBy(按人计心跳数),行数 = 活跃人数,不是事件数 —— 不用动。
    prisma.analyticsEvent.groupBy({
      by: ['userId'], where: { tenantId, occurredAt: at, type: 'session.heartbeat', userId: { not: null } }, _count: { _all: true },
    }),
    prisma.analyticsEvent.count({ where: { tenantId, occurredAt: at } }),
    launchFailureStats(tenantId, since),
  ]);

  // 每天的去重人数。**窗口内每一天都要有一行**(没数据补 0),否则曲线会断在中间,
  // 看着像"那天系统挂了"。SQL 只回答"有数据的那几天",补零仍在这里做。
  const perDay = new Map<string, number>();
  for (const k of dayKeysInWindow(now, days, tzOffsetMin)) perDay.set(k, 0);
  for (const r of daily) {
    // 窗外的(边界毫秒差)直接丢,不新建桶 —— 与改造前同口径
    if (perDay.has(r.day)) perDay.set(r.day, Number(r.users));
  }

  const BUCKETS: Array<{ label: string; max: number }> = [
    { label: '< 15 分钟', max: 15 }, { label: '15–60 分钟', max: 60 },
    { label: '1–3 小时', max: 180 }, { label: '3 小时以上', max: Infinity },
  ];
  const bucketCount = BUCKETS.map((b) => ({ label: b.label, users: 0 }));
  for (const b of beats) {
    const minutes = b._count._all * 5; // 与 HEARTBEAT_MINUTES 同值;心跳数 × 间隔
    const i = BUCKETS.findIndex((x) => minutes < x.max);
    bucketCount[i === -1 ? BUCKETS.length - 1 : i].users++;
  }

  return {
    dailyActive: [...perDay.entries()].map(([day, users]) => ({ day, users })),
    topPages: pages.map((r) => ({ path: r.k, views: Number(r.n) })),
    topGames: games.map((r) => ({ game: r.k, launches: Number(r.n) })),
    onlineBuckets: bucketCount,
    totalEvents: total,
    launchFailures,
  };
}

/**
 * 三方游戏「打开 / 失败 / 按原因」的计数(2026-09-15 战役「三方游戏修复」T03,盘点 #16)。
 *
 * 此前「启动失败」只能在事件明细里逐条翻,运营回答不了「这周点开三方游戏,几成是打不开的、
 * 打不开主要卡在哪」。三条硬口径(`test/launchFailurePlayerFacing.test.ts` 钉着):
 *  ① **租户作用域 + 时间窗下界**都写在这条 SQL 里,不经任何 base 常量展开;
 *  ② **在库里聚合**,回来的行数 = (成功/失败) × 原因数,不随事件量增长 —— 不许把事件拉回内存数
 *     (本文件 `overview` 那三条就是这么被改过来的,「规模:增量不许再犯」);
 *  ③ 只数 `kind = 'provider'`:自研游戏的 `game.launched` 不算进三方的打开次数,否则失败率被稀释。
 * 组装(含原因中文名)交纯层 `launchFailureBreakdown`,名字只从 `LAUNCH_FAILURE_REASON_LABELS` 来。
 */
export async function launchFailureStats(tenantId: string, since: Date): Promise<LaunchFailureBreakdown> {
  const rows = await prisma.$queryRaw<{ type: string; reason: string | null; n: bigint }[]>`
    SELECT type, payload->>'reason' AS reason, count(*) AS n
    FROM "AnalyticsEvent"
    WHERE "tenantId" = ${tenantId} AND "occurredAt" >= ${since}::timestamptz AT TIME ZONE 'UTC'
      AND type IN ('game.launched', 'game.launch_failed') AND payload->>'kind' = 'provider'
    GROUP BY 1, 2`;
  let launched = 0;
  const failedByReason: Array<{ reason: string | null; count: number }> = [];
  for (const r of rows) {
    if (r.type === 'game.launched') launched += Number(r.n);
    else failedByReason.push({ reason: r.reason, count: Number(r.n) });
  }
  return launchFailureBreakdown({ launched, failedByReason });
}

// ── 事件明细 ──────────────────────────────────────────────────────────────

export interface EventRow {
  id: string; type: string; typeLabel: string;
  username: string | null; userId: string | null;
  occurredAt: Date; summary: string;
}

/** 明细流分页上限。深翻到第 100 页是"全表扫"的另一种写法。 */
export const MAX_SKIP = 2_000;

export async function listEvents(args: {
  tenantId: string; days: number; now?: Date;
  username?: string; types?: EventType[]; userId?: string;
  skip?: number; take?: number;
}): Promise<{ rows: EventRow[]; total: number; capped: boolean }> {
  const now = args.now ?? new Date();
  const since = new Date(now.getTime() - args.days * 86_400_000);
  const skip = Math.max(0, Math.min(args.skip ?? 0, MAX_SKIP));
  const take = Math.min(Math.max(1, args.take ?? 20), 100);

  // 运营手上只有**用户名**,不会有内部 id。先把用户名解析成 id,解析不到就返回空
  // (而不是忽略这个筛选条件把全部数据倒出来 —— 那是"筛了个寂寞"的经典形态)。
  let userIds: string[] | undefined;
  if (args.userId) userIds = [args.userId];
  else if (args.username?.trim()) {
    const us = await prisma.user.findMany({
      where: { tenantId: args.tenantId, username: { contains: args.username.trim(), mode: 'insensitive' } },
      select: { id: true }, take: 50,
    });
    userIds = us.map((u) => u.id);
    if (userIds.length === 0) return { rows: [], total: 0, capped: false };
  }

  const where: Prisma.AnalyticsEventWhereInput = {
    tenantId: args.tenantId,
    occurredAt: { gte: since },
    ...(userIds ? { userId: { in: userIds } } : {}),
    // 默认是**行为型减去噪音型**(2026-09-02 盘点 #2):心跳每 5 分钟一条、占整张表 61%,
    // 而它在时间线/明细流里逐条列出来是纯噪音(在线时长那张卡已经完整表达了它)。
    // 实测:一个玩家最近 50 条里 49 条是心跳,而他另有 187 条有用记录被挤在窗口外;
    // 另一个玩家被挤掉的是 1029 条。显式传 `types` 的调用方不受影响(下拉里仍然选得到心跳)。
    ...(args.types && args.types.length > 0 ? { type: { in: args.types } } : { type: { in: DEFAULT_BEHAVIOR_TYPES as EventType[] } }),
  };

  const [rows, total] = await Promise.all([
    prisma.analyticsEvent.findMany({
      where, orderBy: { occurredAt: 'desc' }, skip, take,
      select: { id: true, type: true, userId: true, occurredAt: true, payload: true },
    }),
    prisma.analyticsEvent.count({ where }),
  ]);

  const names = new Map<string, string>();
  const ids = [...new Set(rows.map((r) => r.userId).filter((x): x is string => !!x))];
  if (ids.length > 0) {
    for (const u of await prisma.user.findMany({ where: { tenantId: args.tenantId, id: { in: ids } }, select: { id: true, username: true } })) {
      names.set(u.id, u.username);
    }
  }

  return {
    rows: rows.map((r) => ({
      id: r.id, type: r.type, typeLabel: eventLabel(r.type),
      userId: r.userId, username: r.userId ? names.get(r.userId) ?? null : null,
      occurredAt: r.occurredAt, summary: summarize(r.type, r.payload),
    })),
    total,
    capped: skip >= MAX_SKIP,
  };
}

/**
 * 一行人话摘要。**只从已知字段里挑**,不把整个 payload 倒出来 ——
 * payload 是随事件型演进的,倒出来等于把将来任何新增字段都自动暴露到界面上。
 */
function summarize(type: string, payload: unknown): string {
  const p = (payload ?? {}) as Record<string, unknown>;
  switch (type) {
    case 'page.viewed': return typeof p.path === 'string' ? p.path : '';
    case 'game.launched': return typeof p.game === 'string' ? p.game : '';
    case 'game.launch_failed': {
      const game = typeof p.game === 'string' ? p.game : '';
      const reason = typeof p.reason === 'string' ? (LAUNCH_FAILURE_REASON_LABELS as Record<string, string | undefined>)[p.reason] ?? p.reason : '';
      return [game, reason].filter(Boolean).join(' · ');
    }
    case 'user.login': return p.twoFactor === true ? '二次验证' : '';
    case 'user.registered': return registeredLabel(p);
    case 'withdraw.requested': return typeof p.network === 'string' ? p.network : '';
    case 'withdraw.resolved': return typeof p.outcome === 'string' ? outcomeLabel(p.outcome) : '';
    default: return '';
  }
}

const OUTCOMES: Record<string, string> = {
  APPROVED: '审核放行', REJECTED: '驳回退款', PAID: '链上到账', FAILED: '出款失败退款',
};
const outcomeLabel = (o: string) => OUTCOMES[o] ?? o;

/** 单个玩家的行为时间线(360 抽屉用)。与明细流同一口径,只是锁定了 userId。 */
export async function userTimeline(
  tenantId: string, userId: string, days: number, now = new Date(), take = 50,
): Promise<EventRow[]> {
  const r = await listEvents({ tenantId, userId, days, now, take, skip: 0 });
  return r.rows;
}

// ── 历史(日聚合)────────────────────────────────────────────────────────────
/**
 * 超过保留期的行为数据。
 *
 * ── 这段为什么存在(2026-08-03 盘点)────────────────────────────────────────
 * 归档 job 会把超过 90 天的原始行**压成 `UserDayStat` 再删掉**,而界面对运营说的是
 * 「更早的原始行已被压成日聚合」—— 听起来像换了个形状还在。实情是这张表
 * **全仓零读取方**:压完就再也查不到了。等于每天都在删数据、换一份没人能看的副本。
 *
 * 所以给它接上读侧。**但只回答日聚合真能回答的问题**:
 *  · 每日活跃人数 ✅   · 在线时长 ✅   · 热门游戏 ✅(归档时按游戏留了计数)
 *  · 热门页面 ❌ —— 归档只留了浏览**总数**,没留是哪个页面。这里就不给,
 *    而不是给一个看起来像那么回事的近似值。
 * 少给一栏是诚实,给一栏猜的是下一个假绿。
 */
export interface HistoryResult {
  /** 每日活跃人数(当天有任一被统计行为即算) */
  dailyActive: Array<{ day: string; users: number }>;
  /** 每日在线时长合计(分钟) */
  dailyMinutes: Array<{ day: string; minutes: number }>;
  topGames: Array<{ game: string; launches: number }>;
  /** 覆盖到的最早与最晚一天;null = 这段还没有任何数据 */
  from: string | null;
  to: string | null;
  /** 这一段没有的东西,原样告诉运营,不要让人以为是查询条件写错了 */
  missing: string;
}

export async function historyOverview(tenantId: string, take = 400): Promise<HistoryResult> {
  const rows = await prisma.userDayStat.findMany({
    where: { tenantId },
    select: { userId: true, day: true, onlineMinutes: true, gamesLaunched: true, byGame: true },
    orderBy: { day: 'desc' },
    take: take * 200,
  });

  const byDayUsers = new Map<string, Set<string>>();
  const byDayMinutes = new Map<string, number>();
  const games = new Map<string, number>();
  for (const r of rows) {
    const day = r.day.toISOString().slice(0, 10);
    (byDayUsers.get(day) ?? byDayUsers.set(day, new Set()).get(day)!).add(r.userId);
    byDayMinutes.set(day, (byDayMinutes.get(day) ?? 0) + r.onlineMinutes);
    const bg = (r.byGame as Record<string, number> | null) ?? {};
    for (const [g, n] of Object.entries(bg)) games.set(g, (games.get(g) ?? 0) + (typeof n === 'number' ? n : 0));
  }

  const days = [...byDayUsers.keys()].sort();
  return {
    dailyActive: days.map((d) => ({ day: d, users: byDayUsers.get(d)!.size })),
    dailyMinutes: days.map((d) => ({ day: d, minutes: byDayMinutes.get(d) ?? 0 })),
    topGames: [...games.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([game, launches]) => ({ game, launches })),
    from: days[0] ?? null,
    to: days[days.length - 1] ?? null,
    missing: '这一段没有「热门页面」—— 归档只保留了每人每天的浏览总数,没有保留具体页面',
  };
}
