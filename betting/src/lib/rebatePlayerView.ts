// 玩家返水比例表的**装配口径**(纯层:无 IO、无 `server-only`,所以能真跑单测)。
// PRD `2026-09-07-rebate-venue-split` §3.6;战役 T07。
//
// ── 这个文件回答三件事 ──────────────────────────────────────────────────────
// ① 玩家看到的比例表**有哪几行**(答案:后台场馆表里 `enabled` 的行,一行不多一行不少);
// ② 这些行怎么归到一级类别下、按什么顺序排(PRD §3.6 的三层:一级 → 场馆行 → 费率);
// ③ 阶梯行的「今日在该场馆已打 / 当前档 / 再打多少到下一档」。
//
// ⚠️ **这里不许出现第二套费率解析。** 费率一律经 `rebateVenueSpec.venueRateConfig`
//    取配置、`rebate.rebateRateBps` 算数 —— 与计提侧(`rebateAccrual`)是同两个函数。
//    另写一份「展示用」的解析等于制造一个必然漂移的第二事实源,而漂移之后玩家页上
//    显示的恰恰是「看起来对的错值」,比不显示更糟(这正是本战役要拆掉的旧默认层的形态)。
//
// ⚠️ **一级下没有任何 `enabled` 场馆行时,该一级整个不出现**(PRD Q6 子题,PO 2026-09-07 定)。
//    不是显示「暂无返水」——那会让玩家以为这个厅本来该有返水而今天没有。分组由行**长出来**,
//    所以这条是结构保证:没有行就没有组,不靠一句 `filter` 记得写。
//
// ⚠️ **没定过价的行照样列出来,标「暂无返水」。** 判据是 PRD §3.6 那句
//    「列出来的行 = 后台场馆表里 `enabled` 且带该一级的行」—— 按「有没有定价」再筛一道
//    就是**另算了一套**,而那正是这一节反复强调不许做的事。它同时让 fail-closed 在玩家
//    那一侧也看得见:这一行此刻一分不返,是事实,不该藏起来(藏起来的形态是玩家在那个厅
//    打了一整天、回来发现返水明细里没有它,而比例表当初根本没提过它)。
import { rebateRateBps, rebateDateKey, rebatePrevDateKey } from './rebate';
// 剥 `rt:`/`dy:` 前缀只有一份实现(2026-09-12 收敛:这里原来有个私有的 `venueKeyOf`,
// `api/vip/rewards/route.ts` 里还有一份局部 `stripMode`,两份逐字相同)。
import { stripGroupMode } from './rebateDetailSpec';
import {
  venueRateConfig, venueSettleMode, rebatePricingOf,
  type RebateBlock, type RebatePricing, type RebateSettleMode, type RebateTier,
} from './rebateVenueSpec';
import type { VenueRule } from './venueSpec';

/**
 * 成员规则在**玩家**眼里的词。
 *
 * ⚠️ **与后台那份(`venueOverviewSpec.RULE_TEXT`)刻意差一格**,不是漏同步:
 * 后台把 `vendor` 写成「类别 × 厂商」,是因为那张表要说清一行的**唯一性口径** ——
 * 同一家厂商在不同一级下是不同的行,运营建行时必须看得见这一点。
 * 玩家看到的行本来就按类别分组(2026-09-11 起场馆名只写厂商名,类别由分组交代),再写一次「× 类别」是同一件事说两遍;
 * PRD §3.6 给玩家定的词就是「厂商 / 自建分类 / 指定游戏」。
 *
 * 两份词都写在**能被一起读到的地方**并各自说明理由 —— 散在页面里才是真会漂的形态。
 * `Record<VenueRule, string>` 让**加一种成员规则不填这里就编译不过**。
 */
export const PLAYER_RULE_TEXT: Record<VenueRule, string> = {
  vendor: '厂商', subcat: '自建分类', games: '指定游戏',
  // 2026-09-08:平台自研游戏每款一行。**与后台同词**——
  // 上面那条「只允许差 `vendor` 一格」的守卫当场拦下了我的第一版(玩家侧写「单款游戏」):
  // `vendor` 那一格差异有实质理由(唯一性口径 vs 玩家不需要知道),这一档没有,
  // 无理由的差异正是那条守卫要挡的东西。
  //
  // **这一格是 TypeScript 逼出来的**:`Record<VenueRule, string>` 让加一种规则
  // 不填这里就编译不过 —— 而玩家端这份词从来不在改动清单里(本单的 PRD 就漏了它)。
  game: '单游戏',
};

/** 场馆行喂进来的形状(服务层从 `listVenues` 取,只留展示与定价用得上的字段)。 */
export interface PlayerVenueInput {
  key: string;
  name: string;
  categoryKey: string;
  rule: VenueRule;
  enabled: boolean;
}

/** 一级类别的展示元数据(服务层从 `loadCategoryMaps` 取)。 */
export interface CategoryMetaInput {
  key: string;
  label: string;
  sortOrder: number;
}

/** 比例表里的一行 = 一个场馆。 */
export interface PlayerVenueRate {
  venueKey: string;
  venueName: string;
  categoryKey: string;
  rule: VenueRule;
  /** 「厂商 / 自建分类 / 指定游戏」(见 `PLAYER_RULE_TEXT`,与后台那份差一格且写明了理由)。 */
  ruleLabel: string;
  /** 这一行进没进价目表。`false` = 不计提(不是「返 0%」,见文件头第四条 ⚠️)。 */
  priced: boolean;
  mode: RebateSettleMode;
  pricing: RebatePricing;
  /** 矩阵:玩家自己等级那一格;阶梯:**今日已打对应的当前档**。未定价 = 0。
   *  **阶梯行在「今日已打」没算 / 取不到时为 null**(返水第二期 PRD §3.6):阶梯的当前档是拿今日已打算的,
   *  留一个按 0 算出来的比例在接口里,360 抽屉就会照着写「0%」。 */
  myRateBps: number | null;
  /** 阶梯行才有,按门槛升序。 */
  tiers?: RebateTier[];
  /** 今日在**这个场馆**的有效投注(阶梯定档的底数,PRD D-2)。
   *  实时场馆取当天已结算的行;**次日场馆取实时汇总**(与次日结算同一个函数,返水第二期)。
   *  **null = 没算或取不到**(为什么是空看视图的 `rebateLiveStatus`),绝不用 0 顶替。 */
  todayTurnoverCents: bigint | null;
  /** 阶梯:当前达到第几档(1 起;0 = 还没到第一档)。非阶梯 / 今日已打为空 = null。 */
  tierIndex: number | null;
  /** 下一档门槛(分);已在最高档 / 非阶梯 / 今日已打为空 = null。 */
  nextTierMinCents: number | null;
  /** 再打多少到下一档(分);已在最高档 / 非阶梯 / 今日已打为空 = null。 */
  toNextTierCents: bigint | null;
  /** 下一档的比例(「再打 $X,今天全部流水按 **Y%** 返」的 Y);已在最高档 / 非阶梯 / 今日已打为空 = null。 */
  nextTierBps: number | null;
  /** 今天在这个场馆有没有有效投注(全额撤单的算没有)。今日已打为空 = null。 */
  playedToday: boolean | null;
  /** 今日在这个场馆**已计提**的返水(分)。只有实时场馆当天有数(日结场馆第二天才结),由 `withDayRebate` 填。 */
  todayRebateCents?: bigint;
  /** 昨日在这个场馆的返水(分):昨天打的流水产生的,含今天凌晨结出来的日结部分。由 `withDayRebate` 填。 */
  yesterdayRebateCents?: bigint;
}

/** 一级类别 + 它下面的场馆行。 */
export interface PlayerRebateCategory {
  categoryKey: string;
  categoryLabel: string;
  venues: PlayerVenueRate[];
}

/** 门槛升序的档位副本。**不改入参数组**(配置对象是缓存里那一份,原地 sort 会污染它)。 */
function sortedTiers(tiers: readonly RebateTier[]): RebateTier[] {
  return [...tiers].sort((a, b) => a.minCents - b.minCents);
}

/**
 * 阶梯行的进度:当前第几档、下一档门槛与比例、「再打多少」。
 * 「达到」的边界与 `rebateRateBps` 同一个 `>=`(恰好踩在门槛上算已达,下一档往后指一格)。
 *
 * ⚠️ **`minCents` 是 number,而今日已打是 BigInt** —— 两边比大小前必须先转成同一种数。
 * 混着比在 TS 里根本编译不过,但用 `Number(turnover)` 转过去就会在大额上悄悄掉精度,
 * 所以方向是把门槛转成 BigInt(与 `rebateRateBps` 里那一句同向)。
 */
function tierProgress(tiers: readonly RebateTier[], todayTurnoverCents: bigint): {
  tierIndex: number; nextTierMinCents: number | null; toNextTierCents: bigint | null; nextTierBps: number | null;
} {
  let tierIndex = 0;
  for (const t of sortedTiers(tiers)) {
    const min = BigInt(Math.max(0, Math.floor(t.minCents)));
    if (min > todayTurnoverCents) {
      return { tierIndex, nextTierMinCents: t.minCents, toNextTierCents: min - todayTurnoverCents, nextTierBps: t.bps };
    }
    tierIndex++;
  }
  return { tierIndex, nextTierMinCents: null, toNextTierCents: null, nextTierBps: null };
}

const NO_TIER = { tierIndex: null, nextTierMinCents: null, toNextTierCents: null, nextTierBps: null } as const;

/** 一行场馆 → 一行费率。**费率只由 `venueRateConfig` + `rebateRateBps` 产出。** */
export function venueRateRow(
  venue: PlayerVenueInput,
  block: RebateBlock,
  level: number,
  /** null = 今日已打没算 / 取不到(见 `LiveTurnover`)。 */
  todayTurnoverCents: bigint | null,
  /** 活动加成(批 4b)。**玩家页与计提必须用同一个数** —— 这一栏正是 PRD §3.3 点名的
   *  那个承重点:页面按原价显示、到账按加成算的话,玩家看到 0.5% 而收到 0.75%。 */
  boostBps = 0,
): PlayerVenueRate {
  const cfg = venueRateConfig(block, venue.key);
  const base = {
    venueKey: venue.key,
    venueName: venue.name,
    categoryKey: venue.categoryKey,
    rule: venue.rule,
    ruleLabel: PLAYER_RULE_TEXT[venue.rule],
    todayTurnoverCents,
    playedToday: todayTurnoverCents == null ? null : todayTurnoverCents > 0n,
  };
  if (!cfg) {
    // 没进价目表:模式/定价仍走**取值层那两个函数**(不在这里另判一次 `block.mode`),
    // 但**不给费率**。各判一遍的形态是「未定价的行显示日结、定价之后变实时」,
    // 而那一行的结算方式其实一个字没改过。
    return {
      ...base, priced: false,
      mode: venueSettleMode(block, venue.key), pricing: rebatePricingOf(block),
      myRateBps: 0, ...NO_TIER,
    };
  }
  const tiers = cfg.pricing === 'tiered' ? sortedTiers(cfg.tiers ?? []) : undefined;
  if (tiers && todayTurnoverCents == null) {
    // 阶梯的当前档要拿今日已打算;没算 / 取不到时**整组给空**,不按 0 算(返水第二期 PRD §3.6)——
    // 按 0 算出来的「未达档 · 0%」正是这一期要修的那个缺陷。
    return { ...base, priced: true, mode: cfg.mode, pricing: cfg.pricing, myRateBps: null, tiers, ...NO_TIER };
  }
  return {
    ...base, priced: true,
    mode: cfg.mode, pricing: cfg.pricing,
    // 阶梯:喂今日已打 → 拿到**当前档**;矩阵:与当日打码无关,`rebateRateBps` 走等级那一支(喂 0)。
    // 加成(批 4b)对两种定价都生效 —— 合成口径单源 `promoBoostSpec.boostedRateBps`,与计提同一条。
    // ⚠️ 上面那条早退(阶梯 + 今日已打取不到)返回 `myRateBps: null`,**不参与加成** ——
    //    它根本没给出比例,不是「加成后的 0」。
    myRateBps: rebateRateBps(cfg, level, todayTurnoverCents ?? 0n, boostBps),
    ...(tiers ? { tiers } : {}),
    ...(tiers ? tierProgress(tiers, todayTurnoverCents ?? 0n) : NO_TIER),
  };
}

/**
 * 次日场馆「今日已打」的来源(返水第二期,PRD `2026-09-11-rebate-tiered-phase2` §3.6):
 *   · ok      —— 实时汇总算了;`byVenue` 里没有的场馆 = 今天 0;
 *   · skipped —— 调用方没要(VIP 页 / AI 客服不显示比例表,却共用这个视图);
 *   · failed  —— 算了但失败(服务端已留日志)。
 * 后两档次日场馆一律给空,**不给 0**:给 0 就是本期要修的那个缺陷;页面按状态说话,不从空值去猜。
 */
export type LiveTurnover =
  | { status: 'ok'; byVenue: ReadonlyMap<string, bigint> }
  | { status: 'skipped' }
  | { status: 'failed' };

/**
 * 三层比例表。**行的来源只有一处:传进来的场馆表**。
 *
 * 排序:一级按分类自己的 `sortOrder`(与玩家顶栏品类条、游戏厅同一个序),
 * 同序时按 key 兜底(去随机性:同一份数据每次算出同一个答案);
 * 一级内部**保持入参顺序** —— `listVenues` 已按 `(sortOrder, key)` 排好,
 * 在这里再排一次会与后台返水规则页的行序错开,而那两张表运营要并排着看。
 * (阶梯模式下**返水页**在前端另按冲档远近排 —— `sortTieredVenues`,PO D-3 只在那一页;
 *  360 抽屉照这里的后台行序,客服要拿它和后台对照。)
 *
 * 「今日已打」按结算方式分两路取:实时场馆当天就有结算行,读 `todayTurnover`(已计提的行);
 * 次日场馆当天没有行,读 `live`(实时汇总)。**替代、不相加**(PRD §3.2):当天中途从实时改成次日的
 * 场馆会同时有实时行,而实时汇总已经把全天的注都算进去了,相加就是重复。
 */
export function buildRebateCategories(
  venues: readonly PlayerVenueInput[],
  categories: readonly CategoryMetaInput[],
  block: RebateBlock,
  level: number,
  todayTurnover: ReadonlyMap<string, bigint>,
  live: LiveTurnover,
  /** 活动加成(批 4b)。整张表共用一个数 —— 加成是按玩家给的,不按场馆分。 */
  boostBps = 0,
): PlayerRebateCategory[] {
  const todayOf = (key: string): bigint | null => {
    if (venueSettleMode(block, key) === 'realtime') return todayTurnover.get(key) ?? 0n;
    return live.status === 'ok' ? live.byVenue.get(key) ?? 0n : null;
  };
  const meta = new Map(categories.map((c) => [c.key, c]));
  const groups = new Map<string, PlayerRebateCategory>();
  for (const v of venues) {
    if (!v.enabled) continue; // 禁用的行不收新游戏,也就不该出现在玩家的比例表里
    let g = groups.get(v.categoryKey);
    if (!g) {
      g = {
        categoryKey: v.categoryKey,
        // 认不出的 key 用 key 本身兜底 —— 分类被删/被本站隐藏时仍要有个字,
        // 而不是让整行空着(空名字的行运营和玩家都对不上号)。
        categoryLabel: meta.get(v.categoryKey)?.label ?? v.categoryKey,
        venues: [],
      };
      groups.set(v.categoryKey, g);
    }
    g.venues.push(venueRateRow(v, block, level, todayOf(v.key), boostBps));
  }
  return [...groups.values()].sort((a, b) => {
    const sa = meta.get(a.categoryKey)?.sortOrder ?? Number.MAX_SAFE_INTEGER;
    const sb = meta.get(b.categoryKey)?.sortOrder ?? Number.MAX_SAFE_INTEGER;
    return sa !== sb ? sa - sb : (a.categoryKey < b.categoryKey ? -1 : a.categoryKey > b.categoryKey ? 1 : 0);
  });
}

/**
 * 这个租户要不要做实时汇总:有任何一行**启用、已定价、次日结算**的场馆才要(PRD §3.7 跳过条件)。
 * 全部实时的等级定价租户 → 不要,打开返水页零新增查询。
 * 未定价的次日场馆不计提(次日结算也不汇总它),所以不算「要」。
 */
export function needsLiveTurnover(venues: readonly PlayerVenueInput[], block: RebateBlock): boolean {
  return venues.some((v) => v.enabled && venueRateConfig(block, v.key)?.mode === 'daily');
}

/**
 * 阶梯模式下**返水页**的场馆顺序(PRD §3.4,PO D-3 = A;360 抽屉不用它)。在一个类别内部:
 *   ① 今天打过、还有下一档的 —— 离下一档差得少的在前(差 $100 的排在差 $1,500 的前面);
 *   ② 今天打过、已到最高档的;
 *   ③ 今天没玩 / 今日已打为空的。
 * 同一档里(以及差额相同时)保持入参顺序 = 后台行序。
 * 入参放宽成「BigInt 或字符串」:接口把 BigInt 序列化成字符串,前端拿到的是字符串 —— 同一个函数两边都能用,
 * 前端不必另写一份排序。
 */
export function sortTieredVenues<T extends { playedToday: boolean | null; toNextTierCents: bigint | string | null }>(
  venues: readonly T[],
): T[] {
  const rank = (v: T) => (v.playedToday ? (v.toNextTierCents != null ? 0 : 1) : 2);
  return venues
    .map((v, i) => ({ v, i }))
    .sort((a, b) => {
      const ra = rank(a.v);
      const rb = rank(b.v);
      if (ra !== rb) return ra - rb;
      if (ra === 0) {
        const da = BigInt(a.v.toNextTierCents as bigint | string);
        const db = BigInt(b.v.toNextTierCents as bigint | string);
        if (da !== db) return da < db ? -1 : 1;
      }
      return a.i - b.i;
    })
    .map((x) => x.v);
}

/** 比例表一共几行(空态判定与 360 抽屉的「有没有费率行」共用这一个数)。 */
export function countRebateRows(cats: readonly PlayerRebateCategory[]): number {
  return cats.reduce((n, c) => n + c.venues.length, 0);
}

// ── 今天 / 昨天按场馆的返水数字(2026-09-11 返水页改版)──────────────────────────
//   卡片上的「今日有效投注 / 今日已返 / 昨日返」与顶部的「昨日返水」都从这里取日期键与合并口径。
//   「昨日返水」按 PO 定的口径 A:**昨天打的流水**产生的返水 = 结算行按 dateKey = 昨天求和,
//   含今天凌晨才结出来的日结部分(日结任务每小时跑,零点后约 1 小时内结完)。

/** 今天与昨天的日期键(站点时区)。卡片与顶部共用这一份 —— 各算一次的形态是卡片按一个日界、顶部按另一个。 */
export function rebateDayKeys(now: Date, tzOffsetMin: number): { today: string; yesterday: string } {
  const today = rebateDateKey(now, tzOffsetMin);
  return { today, yesterday: rebatePrevDateKey(today) };
}

/** 一行结算记录里本页用得到的几列。 */
export interface RebateDayRow { groupKey: string; dateKey: string; turnoverCents: bigint; rebateCents: bigint }

export interface RebateDayFigures {
  /** 今日按场馆的有效投注,**只统计已计提的行** —— 所以只给实时场馆用。
   *  次日场馆当天没有行,改读实时汇总(返水第二期,见 `buildRebateCategories` 的 `live`)。 */
  todayTurnover: Map<string, bigint>;
  todayRebate: Map<string, bigint>;
  yesterdayRebate: Map<string, bigint>;
}


export function rebateDayFigures(rows: readonly RebateDayRow[], todayKey: string, yesterdayKey: string): RebateDayFigures {
  const f: RebateDayFigures = { todayTurnover: new Map(), todayRebate: new Map(), yesterdayRebate: new Map() };
  const add = (m: Map<string, bigint>, k: string, v: bigint) => m.set(k, (m.get(k) ?? 0n) + v);
  for (const r of rows) {
    const k = stripGroupMode(r.groupKey);
    if (r.dateKey === todayKey) { add(f.todayTurnover, k, r.turnoverCents); add(f.todayRebate, k, r.rebateCents); }
    else if (r.dateKey === yesterdayKey) add(f.yesterdayRebate, k, r.rebateCents);
  }
  return f;
}

/** 给比例表的每一行补上「今日已返 / 昨日返」。**不改入参**(与 `sortedTiers` 同一条:入参可能是缓存里那一份)。 */
export function withDayRebate(cats: readonly PlayerRebateCategory[], f: RebateDayFigures): PlayerRebateCategory[] {
  return cats.map((c) => ({
    ...c,
    venues: c.venues.map((v) => ({
      ...v,
      todayRebateCents: f.todayRebate.get(v.venueKey) ?? 0n,
      yesterdayRebateCents: f.yesterdayRebate.get(v.venueKey) ?? 0n,
    })),
  }));
}
