// 返水分组键 → 玩家看到的名字。**纯层:无 IO、无 server-only,所以有行为断言。**
//
// ── 为什么要有这一份(2026-09-05,盘点 #10)────────────────────────────────────
// 同一个返水页上,比例表与明细此前各用各的取名:
//   · 比例表 `vipView`:厂商行走 `providerLabel`,其余走 `categoryLabel`;
//   · 明细 `api/vip/rewards`:**一律** `categoryLabel`。
// 而 `categoryLabel` 认不出 key 时回落成 key 本身,于是同一页上
//   厂商:比例表写「Red Tiger」、明细写「REDT」;
//   自建二级:明细直接把**数据库 id** 摆给玩家看。
// 两处代码单看都对 —— 错在没有一处口径(与「玩家端美元金额五种写法」同一形态)。
//
// 现在两处共用本文件的 `rebateGroupLabel`,名字从同一本「名册」里取。
//
// ⚠️ 名册里**只放认得出的 key**。空着的槽位要让解析落到下一档,最终落到
// 「计提时的名称快照 → 裸键」这条兜底链上 —— 那条链是给「分类/二级被删了」用的,
// 不该因为名册里塞了一个 `key → key` 的自映射而永远走不到。

/** 逐游戏专属费率那一行,在比例表里的 key 前缀(明细侧是裸游戏码,两边都认)。 */
export const GAME_ROW_PREFIX = 'game:';

/** 逐游戏行的前缀符号。**比例表与明细共用同一个装饰**,否则同一行在两处长得不一样。 */
export const GAME_ROW_MARK = '🎮 ';

/** 默认层(没有任何上层命中时的兜底桶)在玩家侧的名字。 */
export const DEFAULT_ROW_LABEL = '其他';

/**
 * 一本名册:每个命名空间各一张「key → 显示名」。
 * 服务端由 `rebateLabels.loadRebateNames` 装配;这里只负责查。
 */
export interface RebateNameBook {
  /** 一级分类 key → 本租户口径的分类名(含平台/租户改名) */
  categories: Record<string, string>;
  /** 厂商 key → 显示名(平台覆盖优先,回落 `providers.ts` 的注册表) */
  vendors: Record<string, string>;
  /** 自建二级 id → 标签 */
  subcats: Record<string, string>;
  /** 游戏码 → 游戏名 */
  games: Record<string, string>;
}

export const EMPTY_NAME_BOOK: RebateNameBook = { categories: {}, vendors: {}, subcats: {}, games: {} };

/**
 * 返水分组键 → 显示名。**比例表与明细共用这一个函数。**
 *
 * 明细拿到的桶是一个**裸字符串**,不带「它属于哪一层」—— 所以这里靠命名空间认回去。
 *
 * ⚠️ **一级分类必须排在厂商之前**(2026-09-05 实机撞到)。第一版照抄定价优先级
 * 写成「自建二级 → 厂商 → 一级分类」,结果 `inhouse` 这个 key **两边都有**:
 * 它既是一级分类「⚡ 原创」的 key,也登记在 `providers.ts` 的显示名表里(那是给
 * 后台「一级来源」筛选用的伪厂商)。于是原创那一行在玩家返水表里显示成「自研」。
 * 一级分类是**封闭的一小撮 key**,而厂商表里混着伪厂商 —— 分类先认才是对的。
 * 反过来「厂商码撞上分类 key」不会发生:自研游戏没有厂商,那一层直接跳过。
 *
 * @param snapshot 计提时写进事件的名称快照。**只在四个命名空间都认不出来时用** ——
 *   它的正常取值就是裸 key(见 `rebateAccrual` 的 `groupName`),所以它不是名字来源,
 *   是「这个分类/二级后来被删了」的最后一根稻草。
 */
export function rebateGroupLabel(book: RebateNameBook, key: string, snapshot?: string | null): string {
  if (key === 'default') return DEFAULT_ROW_LABEL;
  const code = key.startsWith(GAME_ROW_PREFIX) ? key.slice(GAME_ROW_PREFIX.length) : key;
  const game = book.games[code];
  if (game) return GAME_ROW_MARK + game;
  return book.subcats[key]
    ?? book.categories[key]
    ?? book.vendors[key]
    ?? (snapshot || key);
}

// ── 返水明细一行的名字(2026-09-11 PRD `2026-09-11-venue-name-vendor-only` §3.3 / D-1)────────────
//   · 场馆名一律取场馆**当前**的名字(与返水比例表同一个来源);场馆被删了、或是场馆模型之前的
//     老分组键,才走上面那条「名册 → 计提快照 → 裸键」的老链。原来只走老链,而老名册不认识场馆,
//     场馆一律落到计提快照 —— 场馆改名之后老明细会永远写着旧名字;
//   · 实时行(一行 = 一笔注)写游戏名;游戏名查不到、老事件没存游戏码、或次日行(整天合计)→ 写场馆名;
//   · 筛选按钮按场馆:**撞名的那几个补「 · 类别」**(D-1 = A),不撞名的只写场馆名 ——
//     场馆名 2026-09-11 起只写厂商名,同一厂商在两个一级下就是两个一模一样的按钮。

/** 一行场馆的当前名字与它的一级类别名(类别取不到给 null)。 */
export interface RebateVenueLabel { name: string; categoryLabel: string | null }
export interface RebateDetailNameRow {
  groupKey: string;
  mode: 'realtime' | 'daily';
  /** 计提事件里的游戏码(2026-09-11 起实时事件才有)。 */
  gameCode: string | null;
  /** 计提事件里存的名称快照。 */
  snapshot: string | null;
}
export interface RebateDetailNames {
  /** 场馆当前名字(老分组键 / 已删场馆走老链)。 */
  groupName: string;
  /** 实时行的游戏名;查不到、老记录、次日行为 null(页面回落到 groupName)。 */
  gameName: string | null;
  /** 筛选按钮上的名字:撞名时带「 · 类别」。 */
  chipName: string;
}

export function rebateDetailNames(
  rows: readonly RebateDetailNameRow[],
  ctx: { book: RebateNameBook; venues: ReadonlyMap<string, RebateVenueLabel>; games: ReadonlyMap<string, string> },
): RebateDetailNames[] {
  // 同一个分组键在整页上只取一次名字(取第一行的快照做兜底),各行之间不会一行一个叫法。
  const nameOfKey = new Map<string, string>();
  for (const r of rows) {
    if (nameOfKey.has(r.groupKey)) continue;
    nameOfKey.set(r.groupKey, ctx.venues.get(r.groupKey)?.name ?? rebateGroupLabel(ctx.book, r.groupKey, r.snapshot));
  }
  // 撞名按**本页出现的分组**数:筛选按钮就是从本页的行里长出来的。
  const uses = new Map<string, number>();
  for (const n of nameOfKey.values()) uses.set(n, (uses.get(n) ?? 0) + 1);
  return rows.map((r) => {
    const groupName = nameOfKey.get(r.groupKey) as string;
    const cat = ctx.venues.get(r.groupKey)?.categoryLabel;
    const game = r.mode === 'realtime' && r.gameCode ? ctx.games.get(r.gameCode) : undefined;
    return {
      groupName,
      // 名字就是码本身 = 查不到(绝不把游戏码显示给玩家)。
      gameName: game && game !== r.gameCode ? game : null,
      chipName: (uses.get(groupName) ?? 0) > 1 && cat ? `${groupName} · ${cat}` : groupName,
    };
  });
}
