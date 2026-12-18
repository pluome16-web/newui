import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import type { EventType } from './eventTypes';
import { loadRebateNames } from './rebateLabels';
import { rebateDetailNames, EMPTY_NAME_BOOK, type RebateVenueLabel } from './rebateLabelSpec';
import { listVenues } from './venues';
import { loadCategoryMaps } from './gameCategories';
import { loadGameNames } from './gameNames';
import { rebateDayWindowUtc } from './rebate';
import { tenantById, tenantTzOffsetMin, DEFAULT_TZ_OFFSET_MIN } from './tenant';
import {
  stripGroupMode, encodeRebateCursor, rebateWindowLower, rebateDayOf,
  REBATE_PAGE_SIZE, REBATE_WINDOW_HOPS,
  type RebateCursor, type RebateDetailRow,
} from './rebateDetailSpec';

// 返水明细的**取数层**(PRD `docs/prd/2026-09-12-rebate-detail-page.md`)。
// 判定口径全在纯层 `rebateDetailSpec`(有单测 + 九条证伪);这里只负责查库。
//
// 两个消费方共用本文件的 `rebateDetailRows`(事件 → 带名字的行):
//   · `/api/vip/rewards`  —— 桌面端那一页,一次最近 300 条(老口径,PRD §12 双轨);
//   · `/api/vip/rebate/detail` —— 手机端那一页,游标分页。
// 名字解析原来整段长在 `rewards/route.ts` 里,搬出来是因为**两个接口都要它** ——
// 抄第二份的形态是同一个场馆在两页上叫两个名字(纪律 ①:先数同类)。

const TYPE: EventType = 'rebate.settled'; // 读侧同源:拼错 = 静默空结果

/** 一个场馆在计提行里的三种键形态:实时 / 日结 / 场馆模型之前的老分组键。 */
function groupKeyVariants(venueKey: string): string[] {
  return [`rt:${venueKey}`, `dy:${venueKey}`, venueKey];
}

type EventRow = { id: string; occurredAt: Date; payload: Prisma.JsonValue };

/**
 * 事件 → 明细行(名字都算好)。
 *
 * 三个名字来源,任一段取不到只让那一档回落,**不整页失败**(这一页的主体是钱):
 * 场馆当前名字(与比例表同源 `listVenues`)· 老分组键名册 · 实时行的游戏名。
 */
export async function rebateDetailRows(tenantId: string, events: readonly EventRow[]): Promise<RebateDetailRow[]> {
  const payloads = events.map((ev) => ev.payload as Record<string, unknown>);
  const groupKeys = payloads.map((p) => stripGroupMode(String(p.groupKey ?? 'default')));
  const gameCodes = payloads
    .filter((p) => p.mode !== 'daily' && typeof p.gameCode === 'string' && p.gameCode)
    .map((p) => String(p.gameCode));
  const [book, venueRows, maps, games] = await Promise.all([
    loadRebateNames(tenantId, groupKeys).catch(() => null),
    listVenues(tenantId).catch(() => []),
    loadCategoryMaps(tenantId).catch(() => null),
    loadGameNames(gameCodes).catch(() => new Map<string, string>()),
  ]);
  const venues = new Map<string, RebateVenueLabel>(venueRows.map((v) => [
    v.key, { name: v.name, categoryLabel: maps?.byKey.get(v.categoryKey)?.label ?? null },
  ]));
  const labels = rebateDetailNames(payloads.map((p, i) => ({
    groupKey: groupKeys[i],
    mode: p.mode === 'daily' ? 'daily' as const : 'realtime' as const,
    gameCode: typeof p.gameCode === 'string' && p.gameCode ? p.gameCode : null,
    snapshot: typeof p.groupName === 'string' && p.groupName ? p.groupName : null,
  })), { book: book ?? EMPTY_NAME_BOOK, venues, games });

  return events.map((ev, i) => {
    const p = payloads[i];
    return {
      at: ev.occurredAt.toISOString(),
      dateKey: p.dateKey != null ? String(p.dateKey) : null,
      groupKey: groupKeys[i],
      groupName: labels[i].groupName,
      gameName: labels[i].gameName,
      chipName: labels[i].chipName,
      mode: p.mode === 'daily' ? 'daily' : 'realtime',
      rateBps: Number(p.rateBps) || 0,
      turnoverCents: p.turnoverCents != null ? String(p.turnoverCents) : null,
      rebateCents: String(p.rebateCents ?? '0'),
    };
  });
}

export interface RebateVenueChip { key: string; name: string }

/**
 * 场馆筛选按钮的清单 = **这个玩家全部有过返水的场馆**(PO 2026-09-12 选 A)。
 *
 * 来源是 `RebateSettlement`(每天每场馆一行,`(tenantId,userId)` 索引),**不是明细事件** ——
 * 从「最近 N 条事件」里长出来的清单会漏掉玩家翻不到的老场馆,而那正是桌面端今天的样子
 * (两端刻意不一致,已登记 PRD §12 第 3 条)。
 *
 * 不设条数上限:一个玩家玩过的场馆天然有界(几十个),给 `take` 反而会静默截断。
 */
export async function rebateVenueChips(tenantId: string, userId: string): Promise<RebateVenueChip[]> {
  const rows = await prisma.rebateSettlement.groupBy({
    by: ['groupKey', 'groupName'],
    where: { tenantId, userId },
    _max: { dateKey: true },
  }).catch(() => [] as { groupKey: string; groupName: string; _max: { dateKey: string | null } }[]);

  // 同一个场馆的实时行与日结行是**一个**场馆(前缀剥掉后合并);排序按「最近有返水」降序。
  const seen = new Map<string, { key: string; snapshot: string; last: string }>();
  for (const r of rows) {
    const key = stripGroupMode(r.groupKey);
    const last = r._max.dateKey ?? '';
    const cur = seen.get(key);
    if (!cur || last > cur.last) seen.set(key, { key, snapshot: r.groupName, last });
  }
  const keys = [...seen.values()].sort((a, b) => (a.last < b.last ? 1 : a.last > b.last ? -1 : 0));
  if (keys.length === 0) return [];

  const [book, venueRows, maps] = await Promise.all([
    loadRebateNames(tenantId, keys.map((k) => k.key)).catch(() => null),
    listVenues(tenantId).catch(() => []),
    loadCategoryMaps(tenantId).catch(() => null),
  ]);
  const venues = new Map<string, RebateVenueLabel>(venueRows.map((v) => [
    v.key, { name: v.name, categoryLabel: maps?.byKey.get(v.categoryKey)?.label ?? null },
  ]));
  // 名字与撞名判定复用明细那一份(`rebateDetailNames`),**不另写** —— 撞名时按钮要带类别,
  // 而那个判定的基数就是「这份清单里有几个同名」。喂 `mode:'daily'` 是因为按钮上不写游戏名。
  const labels = rebateDetailNames(
    keys.map((k) => ({ groupKey: k.key, mode: 'daily' as const, gameCode: null, snapshot: k.snapshot })),
    { book: book ?? EMPTY_NAME_BOOK, venues, games: new Map() },
  );
  return keys.map((k, i) => ({ key: k.key, name: labels[i].chipName ?? labels[i].groupName }));
}

/**
 * **某一天的完整合计**(分)—— 给无限滚动那一页的「当日 +$X」用(2026-09-12,PO 定)。
 *
 * ── 为什么需要 ────────────────────────────────────────────────────────────
 * 那一页的**最新那一天**永远只加载了一部分(`completeRebateDays` 的例外分支:不渲染它
 * 首屏就是空的)。只按已加载行求和的话,**玩家第一眼看到的今日返水偏小** ——
 * 实测一天 200 笔的账号显示 $100 而真值 $500,而他看一眼就关掉了,不会滑到底。
 *
 * ── 为什么用事件表而不是 `RebateSettlement` ────────────────────────────────
 * 计提表有现成的 `dateKey` + `rebateCents`,看着更省。**但它是另一套口径**:
 * 冲正会减计提表,而明细里那一行还在 —— 于是「当日合计」会小于「下面各行加起来」,
 * 玩家拿计算器一加就对不上。这里用**同一张事件表 + 同一个 `rebateDayOf`**,
 * 所以「合计」与「各行之和」在结构上恒等(那一天加载完时逐分相同,E2E 钉住)。
 *
 * ── 扫描量 ────────────────────────────────────────────────────────────────
 * 两段 OR:实时行按 `occurredAt` 落在那一天(索引范围,一天的量);日结行按
 * `payload.dateKey`,并加 `occurredAt >= 那天零点`(日结的到账**必然不早于**归属日)。
 * 调用方只为「最新那一天」算,所以第二段的范围里几乎没有行 —— 那一天已经是最新的。
 *
 * ⚠️ **归属日的精确判定在内存里做**(`rebateDayOf`),不在 SQL 里重写一套 ——
 * SQL 里那份必然与客户端漂移,而漂移的形态是「合计与各行差一笔」。
 *
 * ⚠️ **接受的风险(并发)**:算合计与取行是两次查询,中间若恰好又计提了一笔,
 * 合计会比各行多/少那一笔。只在玩家滑动期间有新返水时出现,而对比修掉的那个
 * 「偏小 80%」是巨大改善。要彻底消除得把两次查询放进同一个快照,不值得。
 */
export async function rebateDayTotal(args: {
  tenantId: string;
  userId: string;
  /** `YYYY-MM-DD`,站点时区。 */
  day: string;
  tzOffsetMin: number;
  /** 与列表同一个筛选(否则合计会含别的场馆)。 */
  venueKey: string | null;
}): Promise<bigint> {
  const { tenantId, userId, day, tzOffsetMin, venueKey } = args;
  const [dayStart, dayEnd] = rebateDayWindowUtc(day, tzOffsetMin);
  const and: Prisma.AnalyticsEventWhereInput[] = [{
    OR: [
      // 实时行:到账落在那一天(它的归属日就是到账时刻的站点日)
      { occurredAt: { gte: dayStart, lt: dayEnd } },
      // 日结行:归属日写在 payload 里,到账不早于那一天
      { AND: [{ occurredAt: { gte: dayStart } }, { payload: { path: ['dateKey'], equals: day } }] },
    ],
  }];
  if (venueKey) and.push({ OR: groupKeyVariants(venueKey).map((k) => ({ payload: { path: ['groupKey'], equals: k } })) });

  const rows = await prisma.analyticsEvent.findMany({
    where: { tenantId, userId, type: TYPE, AND: and },
    select: { occurredAt: true, payload: true },
  });
  let total = 0n;
  for (const ev of rows) {
    const p = ev.payload as Record<string, unknown>;
    const row = {
      at: ev.occurredAt.toISOString(),
      dateKey: p.dateKey != null ? String(p.dateKey) : null,
      mode: p.mode === 'daily' ? 'daily' : 'realtime',
    };
    // 精确按归属日过滤:上面那两段 OR 会多捞(比如别的天的日结行到账落在这一天)。
    if (rebateDayOf(row, tzOffsetMin) !== day) continue;
    total += BigInt(String(p.rebateCents ?? '0'));
  }
  return total;
}

export interface RebateDetailFeed {
  rows: RebateDetailRow[];
  /** **实际生效的场馆筛选**(null = 全部)。传了一个这个玩家没有返水的 key 时会回落成 null,
   *  客户端照它高亮按钮 —— 不回报的话,地址里带着一个无效 key 的玩家会看到「全部场馆」的列表
   *  而某个按钮亮着,或者反过来页面空着却不知道为什么。 */
  venue: string | null;
  /** 下一批的游标;`null` = 到底了。 */
  nextCursor: string | null;
  hasMore: boolean;
  /** 只有首批(没带游标)才给。 */
  venues?: RebateVenueChip[];
  /**
   * **那一天的完整合计**(分的十进制串),只给**最新那一天**、只在首批给。
   *
   * 客户端把它喂进 `groupRebateByDay`,那一天就显示真值而不是"已加载行之和"。
   * 为什么只需要一天:`completeRebateDays` 返回的天里**只有最新那一天可能不完整**
   * (其余天的行全在手,求和就是真值)—— 这条性质由 `test/rebateDetailSpec.test.ts`
   * 的不变量用例钉住。
   */
  dayTotals?: Record<string, string>;
}

/**
 * `venue` 参数校验:只认**这个玩家真有返水**的场馆,否则回落 null(= 全部)。
 *
 * 非法值直接当筛选条件的形态是「页面永远空着」,而玩家的结论会是"我在这个场馆没返水"。
 * 一次 `findFirst` 走 `(tenantId,userId)` 索引,很便宜。
 *
 * 说清一句免得下一个人误判:这里从地址栏取的是**筛选维度,不是租户身份** ——
 * 查询的 where 仍然是 `{ tenantId: 会话, userId: 会话 }`,与隔离红线
 * 「`tenantId` 绝不从 query 取」不冲突。
 */
export async function resolveRebateVenueKey(tenantId: string, userId: string, raw: string | null): Promise<string | null> {
  if (!raw || raw === 'all') return null;
  if (!/^[A-Za-z0-9_:.-]{1,120}$/.test(raw)) return null;
  const hit = await prisma.rebateSettlement.findFirst({
    where: { tenantId, userId, groupKey: { in: groupKeyVariants(raw) } },
    select: { id: true },
  }).catch(() => null);
  return hit ? raw : null;
}

/**
 * 取一批明细。
 *
 * ── 「全部场馆」态 ─────────────────────────────────────────────────────────
 * `(occurredAt, id)` keyset + `take: PAGE + 1`,走 `(tenantId,userId,type,occurredAt)` 索引。
 * 多取的那一条只用来判「还有没有更多」,不返回 —— 比另查一次便宜。
 *
 * ── 「只看某个场馆」态 ───────────────────────────────────────────────────────
 * `payload` 上没有索引,所以这是「按 occurredAt 倒序扫索引、回表读 payload、逐行过滤」。
 * 记录密集的场馆很快凑够(扫得少),而**一个很久没玩的场馆会一路扫到底**。所以每批带
 * 时间窗下界,凑不够就挪窗口,一次请求最多挪 `REBATE_WINDOW_HOPS` 次,**扫描面因此有界**。
 *
 * ⚠️ 挪完还没凑够时会返回**一行都没有 + hasMore:true**。那不是"到底了" ——
 * 客户端**必须自己续请求**,不能交给滚动哨兵(高度不变 → 哨兵不再进视口 → 加载悄悄停住,
 * 而屏幕上与"到底了"一模一样,玩家会以为自己只有这么点历史)。见 PRD §3.4。
 *
 * ⚠️ 判「到底了」只认**该玩家最早一条事件的时刻**,不认 `RebateSettlement` 有没有更早的天:
 * 后者的 `dateKey` 按计提时的业务时刻算,而明细里实时行的归属日按事件时刻算 ——
 * 延迟结算跨日时两者差一天,拿它判终止会静默丢掉最后一行。
 * 这次查询只在**筛选态且窗口耗尽**时才发生(PRD 写的是"首批查一次",实现更省:
 * 非筛选态用 `take: PAGE + 1` 就够,压根不需要它)。
 */
export async function rebateDetailFeed(args: {
  tenantId: string;
  userId: string;
  cursor: RebateCursor | null;
  venueKey: string | null;
}): Promise<RebateDetailFeed> {
  const { tenantId, userId, cursor, venueKey } = args;
  const scope = { tenantId, userId, type: TYPE };
  const select = { id: true, occurredAt: true, payload: true } as const;

  // 纯时刻游标(`id === null`)= 严格早于那一刻,见 `RebateCursor.id` 的注释。
  const keyset = (c: RebateCursor): Prisma.AnalyticsEventWhereInput => (c.id === null
    ? { occurredAt: { lt: new Date(c.at) } }
    : { OR: [{ occurredAt: { lt: new Date(c.at) } }, { occurredAt: new Date(c.at), id: { lt: c.id } }] });
  const venueFilter: Prisma.AnalyticsEventWhereInput | null = venueKey
    ? { OR: groupKeyVariants(venueKey).map((k) => ({ payload: { path: ['groupKey'], equals: k } })) }
    : null;

  const and: Prisma.AnalyticsEventWhereInput[] = [];
  if (cursor) and.push(keyset(cursor));
  if (venueFilter) and.push(venueFilter);

  const order: Prisma.AnalyticsEventOrderByWithRelationInput[] = [{ occurredAt: 'desc' }, { id: 'desc' }];

  let found: EventRow[] = [];
  let exhaustedAt: Date | null = null; // 筛选态:窗口一路挪到了这个时刻还没凑够

  if (!venueFilter) {
    found = await prisma.analyticsEvent.findMany({
      where: { ...scope, AND: and }, orderBy: order, take: REBATE_PAGE_SIZE + 1, select,
    });
  } else {
    let upper = cursor ? new Date(cursor.at) : new Date();
    for (let hop = 0; hop < REBATE_WINDOW_HOPS && found.length <= REBATE_PAGE_SIZE; hop++) {
      const lower = rebateWindowLower(upper);
      // ⚠️ **第二跳起必须带上界**,否则窗口是 `(lower, ∞)` —— 把上一跳已经取过的行
      // **再取一遍**,同一笔返水在列表里出现两次。这个缺陷实机没暴露(当时筛的那个场馆
      // 恰好在最后一跳才命中,循环随即结束),是 `e2e-rebate-detail-feed` ④ 抓到的。
      // 第一跳不用上界:有游标时由 keyset 管,没游标时上界就是「现在」。
      // 边界恰好接上:本跳是 `gt: lower`(不含 lower 那一刻),下一跳是 `lte: lower`。
      const window: Prisma.AnalyticsEventWhereInput = hop === 0
        ? { occurredAt: { gt: lower } }
        : { occurredAt: { gt: lower, lte: upper } };
      const batch = await prisma.analyticsEvent.findMany({
        where: { ...scope, AND: [...and, window] },
        orderBy: order, take: REBATE_PAGE_SIZE + 1 - found.length, select,
      });
      found = found.concat(batch);
      upper = lower;
      exhaustedAt = lower;
    }
    if (found.length > REBATE_PAGE_SIZE) exhaustedAt = null; // 凑够了,窗口没耗尽
  }

  const page = found.slice(0, REBATE_PAGE_SIZE);
  const last = page[page.length - 1];
  let hasMore = found.length > REBATE_PAGE_SIZE;
  let nextCursor: string | null = hasMore && last
    ? encodeRebateCursor({ at: last.occurredAt.toISOString(), id: last.id })
    : null;

  if (exhaustedAt) {
    // 窗口耗尽:更早还有没有这个玩家的返水?有就继续(哪怕这一批一行都没取到)。
    const earliest = await prisma.analyticsEvent.findFirst({
      where: scope, orderBy: { occurredAt: 'asc' }, select: { occurredAt: true },
    });
    hasMore = !!earliest && earliest.occurredAt < exhaustedAt;
    // 游标推到窗口下界(而不是最后一行)—— 否则下一批会把这段已经扫过的窗口再扫一遍。
    // **纯时刻游标**:下一批要的是「下界那一刻(含)往前」,而本批取的是 `gt: 下界`。
    nextCursor = hasMore ? encodeRebateCursor({ at: exhaustedAt.toISOString(), id: null }) : null;
  }

  const rows = await rebateDetailRows(tenantId, page);

  // 首批额外给两样:场馆胶囊清单,以及**最新那一天的完整合计**。
  // 后续批次不算 —— 客户端首批就拿到了,而那一天的合计不会因为多加载几批而变。
  let extras: Pick<RebateDetailFeed, 'venues' | 'dayTotals'> = {};
  if (!cursor) {
    const venues = await rebateVenueChips(tenantId, userId);
    let dayTotals: Record<string, string> | undefined;
    if (rows.length > 0) {
      const tenant = await tenantById(tenantId).catch(() => null);
      const tz = tenant ? tenantTzOffsetMin(tenant) : DEFAULT_TZ_OFFSET_MIN;
      // **最新那一天 = 首批各行归属日里最大的那个**,不是"第一行的日期" ——
      // 第一行可能是一条补结的日结行(到账最晚、归属日却很早)。
      let latest: string | null = null;
      for (const r of rows) {
        const d = rebateDayOf(r, tz);
        if (latest === null || d > latest) latest = d;
      }
      if (latest) {
        const total = await rebateDayTotal({ tenantId, userId, day: latest, tzOffsetMin: tz, venueKey })
          .catch(() => null);
        // 取不到就不给这个字段 —— 客户端退回"已加载行之和"(偏小,但不是错误的数)。
        // 整页不因为一个汇总数字失败,这一页的主体是那些行。
        if (total !== null) dayTotals = { [latest]: String(total) };
      }
    }
    extras = { venues, ...(dayTotals ? { dayTotals } : {}) };
  }

  return {
    rows,
    venue: venueKey,
    nextCursor,
    hasMore,
    ...extras,
  };
}
