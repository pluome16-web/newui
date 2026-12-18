import 'server-only';
import { prisma } from './prisma';
import { EVENT_TYPES, isPlayerVisible, isArchivableDespiteTier, type EventType } from './eventTypes';
import { dayKeyInTz } from './analyticsSpec';
import { tenantTzOffsetMin } from './tenant';

// 行为埋点的归档(地基批 3)。事件表「只增不删」的那一半就在这里收口。
//
// ── 为什么归档必须和埋点**同一批**交付 ────────────────────────────────────
// 埋点是每人每天几十行的量级,是全表最快的增量源。先埋后归档的形态,现实里
// 表现为「表涨到没人敢动了才想起来要清」—— 而那时清理本身已经是一次高风险操作。
// 所以本批的判据是:**不做完归档不算交付**。
//
// ── 这个 job 会删数据,所以它的护栏比功能本身重要 ──────────────────────────
// ① **按 tier 过滤,不按 type 枚举**。写死一张「可删 type 列表」的话,将来有人
//    新增 telemetry 型忘了加进去 → 那型永远不清(静默失效的温和版);更糟的是
//    有人把某个资金类 type 手滑写进列表 → **删掉资金事实**(灾难版)。
//    tier 是注册表里的字段,新增型天然带上,漏不了也错不了。
// ② **先聚合、再删,同一个事务**。反过来(先删后聚合)一旦中途失败,数据没了、
//    聚合也没有,不可逆。
// ③ **按天窗口分批**:一次删三个月的行会长时间持锁。
// ④ 聚合行的锚是 `(tenantId, userId, day)` 唯一键 + 累加 upsert ——
//    job 重跑/半途失败重来不会长出第二行,也不会把已聚合的数字翻倍
//    (删除与聚合同事务,所以"已聚合但没删"的中间态不存在)。

/** 默认保留期:原始行超过它就被压成日聚合。配置项 `ANALYTICS_RETENTION_DAYS`。 */
export const DEFAULT_RETENTION_DAYS = 90;

/** 心跳间隔(分钟)—— 在线时长 = 心跳数 × 它,`/api/track` 的心跳时间闸也用它。
 *
 *  ⚠️ 客户端 `TrackBeacon` 里有一份同值常量,**它不能 import 本文件**(server-only)。
 *  两边漂了的后果是在线时长整体乘错倍数、且完全无声,所以由
 *  `test/trackPaths.test.ts` 的常量一致性断言钉住 —— 改一边就会红。 */
export const HEARTBEAT_MINUTES = 5;

/** 单次事务处理的原始行上限。一整天的行可能有几十万条,
 *  一次性 findMany 会把它们全读进内存、并让一个事务持锁很久。 */
const CHUNK = 5_000;

export function retentionDays(): number {
  const raw = Number(process.env.ANALYTICS_RETENTION_DAYS);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEFAULT_RETENTION_DAYS;
}

/**
 * **可归档的 type = telemetry 档,且不是玩家端直接读的**。
 * 这是本文件唯一一处决定「什么能删」的地方 —— 派生自注册表,不是手抄的清单。
 *
 * ── 为什么 tier 一个人回答不了这个问题(2026-09-02 盘点)──────────────────
 * `tier` 表达的是**投递可靠性**(丢了要不要补),不是**保留策略**(删了还找不找得回)。
 * 两件事一开始重合(资金事实都是 trigger 档),然后分叉了:
 *
 *   `rebate.settled` 是 telemetry 档 —— 这个判定是**对的**,它不触发任何订阅者;
 *   而它同时是玩家「返水明细」页的**唯一数据源**(计提不写账本分录,
 *   `RebateAccrualLog` 只存幂等锚、没有金额)。
 *
 * 两个判定各自都对,合起来是:90 天后玩家的返水明细每天丢掉最老的一天,永久且静默。
 * 我逐个核过 19 个 telemetry 型,**只有这一型**没有"另一张表"兜底,其余都有
 * (BonusGrant / RewardGrant / VipReward / User.vipLevel / UserDayStat)。
 *
 * 所以判据加上第二问:**这一型玩家端直接读吗**。注册表上早就有 `playerVisible`
 * 这个字段,它的注释写的正是「归档/留存策略必须给这类 type 设最短保留期」——
 * 缺的只是有人来读它。`test/analyticsArchive.test.ts` 钉住这条,写反了会红。
 *
 * ── ⚠️ 第三问(2026-09-19,积木台批 4):tier 不是保留策略,别再拿它当代理 ──────
 * `user.login` / `user.registered` 本批升到了 `trigger`(它们要承载「注册送」
 * 「当日首次登录送」)。**它们是什么档,与它们该不该归档无关** —— 事实源仍然是
 * `LoginEvent` / `User.createdAt`,玩家页仍然不读它们。只按 tier 判的话,升档的
 * 那一刻登录事件就**再也不会被归档**:事件表按登录量无限长,而 `UserDayStat.logins`
 * 从此不再增加(行为数据页里「超过保留期」的那一半直接停更),两件事都零报错。
 * 所以归档判据现在读注册表上的 `archivableDespiteTier`,升档的型自己表态。
 */
export function archivableTypes(): EventType[] {
  return (Object.keys(EVENT_TYPES) as EventType[])
    .filter((t) => (EVENT_TYPES[t].tier === 'telemetry' || isArchivableDespiteTier(t)) && !isPlayerVisible(t));
}

/** 归档只统计这几型;其余 telemetry(如 vip.levelup)只删不计数,它们的事实源另有其表。 */
const COUNTED = {
  login: 'user.login',
  page: 'page.viewed',
  beat: 'session.heartbeat',
  launch: 'game.launched',
} as const;

export interface ArchiveSummary {
  /** 处理了几个日窗口 */
  days: number;
  /** 压进 UserDayStat 的行数 */
  aggregated: number;
  /** 删除的原始事件行数 */
  deleted: number;
  /**
   * **这一轮跑完之后,还有多少行超期未归档**(2026-09-02 盘点 #5)。
   *
   * 没有这个数的话,「什么都没删」有两种截然不同的含义而外面分不出来:
   *  · cutoff 还没到 / 已经追平 → `deleted: 0` 是**正确**的;
   *  · 归档卡住了(判定写坏、库报错被吞、类型清单空了)→ `deleted: 0` 是**故障**。
   * 而归档是唯一挡住事件表无限增长的东西,卡住的表现就是表一直长、页面越来越慢。
   *
   * `maxBatches` 会合法地截断一轮(首次上线积压很多天时分多轮追平),
   * 所以判据是「**有积压 且 这一轮一行都没删**」,不是「有积压」——
   * 后者会在正常追平期间天天报黄,而永远黄着的牌等于没有牌。
   */
  backlog: number;
  cutoff: string;
}

const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

/**
 * 聚合行的 `day` 用**租户本地日**,不是 UTC 日。
 *
 * ── 2026-08-03 改的,趁表还是空的 ──────────────────────────────────────────
 * 原来这里直接拿处理窗口的 UTC 起点当天键,而本页其余口径(`overview` 的每日活跃、
 * 漏斗的日界)走的都是 `dayKeyInTz` 的**租户本地日**(口径②,默认 UTC+8)。
 * 两套日界差 8 小时:同一批事件,概览说是 3 号、聚合行说是 2 号 —— 而且**不会报错**,
 * 只表现为「某天特别高」。这与 #219(周期键锚在"此刻"而不是日历边界)同类。
 * 现在表里一行都没有(要原始行超 90 天才写),改一次是零成本;等有了真数据就是一次带回填的迁移。
 *
 * 注意窗口仍按 UTC 日切 —— 那只是分批的粒度。**归属由每一行自己的时刻决定**,
 * 所以一个 UTC 日窗口会跨两个租户本地日,这是对的。
 */
export function localDay(occurredAt: Date, tzOffsetMin: number): Date {
  return new Date(`${dayKeyInTz(occurredAt, tzOffsetMin)}T00:00:00.000Z`);
}

/**
 * 跑一轮归档。`maxBatches` 是**批次**上限(不是天数):一天的行超过 CHUNK 时
 * 会占用多个批次。首次上线历史积压很多天时分多轮追平,比一口气吞完安全。
 */
export async function archiveAnalytics(now = new Date(), maxBatches = 20): Promise<ArchiveSummary> {
  const cutoff = utcDay(new Date(now.getTime() - retentionDays() * 86_400_000));
  const types = archivableTypes();
  const summary: ArchiveSummary = { days: 0, aggregated: 0, deleted: 0, backlog: 0, cutoff: cutoff.toISOString() };

  const daysSeen = new Set<number>();
  for (let i = 0; i < maxBatches; i++) {
    // 最老的一条待归档 telemetry 行决定下一个窗口 —— 不用固定起点,天然跳过空洞的日子。
    const oldest = await prisma.analyticsEvent.findFirst({
      where: { type: { in: types }, occurredAt: { lt: cutoff } },
      orderBy: { occurredAt: 'asc' },
      select: { occurredAt: true },
    });
    if (!oldest) break;

    const from = utcDay(oldest.occurredAt);
    const to = new Date(from.getTime() + 86_400_000);

    // **分块**:取一批 → 聚合 → 只删这一批的 id。日聚合行用 increment 累加,
    // 所以同一天分多批处理与一次处理结果相同(删除与聚合同事务 → 不会重复计)。
    const rows = await prisma.analyticsEvent.findMany({
      where: { type: { in: types }, occurredAt: { gte: from, lt: to } },
      select: { id: true, tenantId: true, userId: true, type: true, payload: true, occurredAt: true },
      orderBy: { occurredAt: 'asc' },
      take: CHUNK,
    });

    // 每个租户的时区各不相同,取一次做成表 —— 逐行查会把一个批次变成几千次查询。
    const tenantIds = [...new Set(rows.map((r) => r.tenantId))];
    const tenants = await prisma.tenant.findMany({ where: { id: { in: tenantIds } } });
    const tzOf = new Map(tenants.map((t) => [t.id, tenantTzOffsetMin(t)]));

    // 聚合成 (租户, 用户, 租户本地日) 一行。userId 为 null 的系统级 telemetry 行没有归属人,只删不聚合。
    const acc = new Map<string, { tenantId: string; userId: string; day: Date; logins: number; pageViews: number; beats: number; launches: number; byGame: Record<string, number> }>();
    for (const r of rows) {
      if (!r.userId) continue;
      const day = localDay(r.occurredAt, tzOf.get(r.tenantId) ?? 480);
      const k = `${r.tenantId}|${r.userId}|${day.getTime()}`;
      const cur = acc.get(k) ?? { tenantId: r.tenantId, userId: r.userId, day, logins: 0, pageViews: 0, beats: 0, launches: 0, byGame: {} };
      if (r.type === COUNTED.login) cur.logins++;
      else if (r.type === COUNTED.page) cur.pageViews++;
      else if (r.type === COUNTED.beat) cur.beats++;
      else if (r.type === COUNTED.launch) {
        cur.launches++;
        const g = (r.payload as { game?: unknown } | null)?.game;
        if (typeof g === 'string') cur.byGame[g] = (cur.byGame[g] ?? 0) + 1;
      }
      acc.set(k, cur);
    }

    // 聚合 + 删除**同事务**:任何一半失败都整体回滚,不会出现"删了但没统计"。
    await prisma.$transaction(async (tx) => {
      for (const v of acc.values()) {
        const where = { tenantId_userId_day: { tenantId: v.tenantId, userId: v.userId, day: v.day } };
        const prev = await tx.userDayStat.findUnique({ where });
        const prevByGame = (prev?.byGame as Record<string, number> | null) ?? {};
        const mergedByGame = { ...prevByGame };
        for (const [g, n] of Object.entries(v.byGame)) mergedByGame[g] = (mergedByGame[g] ?? 0) + n;
        await tx.userDayStat.upsert({
          where,
          create: {
            tenantId: v.tenantId, userId: v.userId, day: v.day,
            logins: v.logins, pageViews: v.pageViews,
            onlineMinutes: v.beats * HEARTBEAT_MINUTES, gamesLaunched: v.launches,
            byGame: mergedByGame,
          },
          update: {
            logins: { increment: v.logins },
            pageViews: { increment: v.pageViews },
            onlineMinutes: { increment: v.beats * HEARTBEAT_MINUTES },
            gamesLaunched: { increment: v.launches },
            byGame: mergedByGame,
          },
        });
      }
      // **只删这一批读到的行**(按 id)。用「窗口条件」再删一次是危险的:
      // 分块之后窗口里还有没读到的行,按条件删会把它们**未经聚合就删掉**。
      // 按 id 删的另一个好处:天然不可能删到 types 之外的行(id 就是从过滤结果里来的)。
      await tx.analyticsEvent.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
    });

    daysSeen.add(from.getTime());
    summary.days = daysSeen.size;
    summary.aggregated += acc.size;
    summary.deleted += rows.length;
  }

  summary.backlog = await countArchiveBacklog(types, cutoff);
  return summary;
}

/**
 * 跑完之后还剩多少超期行 —— 见 `ArchiveSummary.backlog` 的说明。
 *
 * **跨租户**:归档本来就是全平台一起做的,这个数只进任务摘要与降级判据,
 * 不落到任何租户页面上(登记在 `crossTenantSweeps.ts`)。
 * 抽成具名函数是因为隔离守卫按「最近的声明」归属查询,写在 `archiveAnalytics`
 * 尾部时会被归到一个局部 `const` 上,登记表就对不上了。
 *
 * 代价是常数级(走 `@@index([occurredAt])`),换来的是「归档到底追平了没有」有答案。
 */
async function countArchiveBacklog(types: EventType[], cutoff: Date): Promise<number> {
  return prisma.analyticsEvent.count({ where: { type: { in: types }, occurredAt: { lt: cutoff } } });
}
