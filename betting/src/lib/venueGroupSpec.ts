// 场馆页「按一级类别分组」的**口径**(纯层:无 IO、无 `server-only`,所以能真跑单测)。
// 2026-09-08 用户拍板:场馆表改成树 —— 一级类别一行,展开看这个厅下面的场馆。
//
// ── 为什么要单独一个文件 ──────────────────────────────────────────────────
// 分组这件事最容易出的错**不是排序不好看,是丢行**:某一行的 `categoryKey` 落在
// 分组逻辑的缝里(不在类别表里、拼错、空串),它就从树里整个消失 —— 而页面看起来
// 完全正常(其余行都在、也不报错),运营只会以为"这一行还没建"。表格不渲染、
// typecheck 也不看这种事,所以判据必须写成**能喂数据跑一遍**的函数。
// 行为断言在 `test/venueGroupSpec.test.ts`,承重的那条是「进去几行出来几行」。

/** 分组只看这几格 —— 收窄成最小面,页面的行类型再宽也能喂进来。 */
export interface VenueGroupInput {
  key: string;
  categoryKey: string;
  sortOrder: number;
  enabled: boolean;
}

export interface VenueGroup<T extends VenueGroupInput> {
  categoryKey: string;
  /** 该一级类别在类别表里的排序值;表里没有它时是 `Number.MAX_SAFE_INTEGER`(排最后)。 */
  order: number;
  rows: T[];
  enabledCount: number;
  disabledCount: number;
}

/** 类别表里没有的一级 —— 排在最后。收不到游戏的行混在中间只会打断厅的连续性。 */
export const UNKNOWN_CATEGORY_ORDER = Number.MAX_SAFE_INTEGER;

/**
 * 按一级类别把场馆行分组。
 *
 * - **一行都不许丢**:`categoryKey` 认不出来的照样成组(组名由调用方回退成 key 本身),
 *   因为"看不见"比"排得不好"严重一个数量级 —— 前者让运营以为这一行不存在。
 * - **空组不产生**:只从现有行分组,不把整张类别表铺开。铺开的话运营会看到一堆
 *   点开是空的厅,而那不是待办(自动行由目录同步建,没游戏的厅本来就不该有行)。
 * - 组间按类别的 `sortOrder`(与玩家端顶栏品类条同源),组内按运营排的 `sortOrder`,
 *   最后按 `key` 兜底 —— 兜底那层是为了同一份数据每次画出同一个顺序(去随机性)。
 *
 * @param categoryOrder 一级类别 key → 它的 sortOrder(由服务端直出的类别表建)。
 */
export function groupVenuesByCategory<T extends VenueGroupInput>(
  rows: readonly T[],
  categoryOrder: ReadonlyMap<string, number>,
): VenueGroup<T>[] {
  const byCat = new Map<string, T[]>();
  for (const r of rows) {
    const arr = byCat.get(r.categoryKey);
    if (arr) arr.push(r);
    else byCat.set(r.categoryKey, [r]);
  }

  const groups: VenueGroup<T>[] = [...byCat.entries()].map(([categoryKey, list]) => {
    const sorted = [...list].sort((a, b) => a.sortOrder - b.sortOrder || a.key.localeCompare(b.key));
    return {
      categoryKey,
      order: categoryOrder.get(categoryKey) ?? UNKNOWN_CATEGORY_ORDER,
      rows: sorted,
      enabledCount: sorted.filter((r) => r.enabled).length,
      disabledCount: sorted.filter((r) => !r.enabled).length,
    };
  });

  return groups.sort((a, b) => a.order - b.order || a.categoryKey.localeCompare(b.categoryKey));
}

/**
 * 树里父行的行键。**前缀 `cat:` 是刻意选的**:场馆 key 要么是自动行的 `v:…`、
 * 要么是手工行(建行 zod 只放行 `^[a-z0-9][a-z0-9_-]{1,39}$`,不含冒号),
 * 两种都不可能等于 `cat:<something>` —— 父行与子行的行键因此结构上不会撞。
 * 撞了的后果是 antd 拿同一个 key 认两行,展开/选中会串到另一行上。
 */
export function venueGroupRowKey(categoryKey: string): string {
  return `cat:${categoryKey}`;
}

// ── 树的**装配**(T09,2026-09-09)────────────────────────────────────────────
// 分组口径(上面那个 `groupVenuesByCategory`)一直只有一份,而它外面那层装配
// ——「把每一组翻成一个带 `children` 的父行」—— 曾经在**三个页面里各写了一遍**
// (场馆页内联 · 打码贡献页内联 · 返水规则页的 `rebateVenueTree`),逐字一样。
// T07 与 T08 各自独立报了同一句话:「以后改树的形态要改三遍,而漏改一处不会红」。
//
// 收成一份放**这里**而不是返水页自己的纯层:分组的家在这个文件,装配跟着回家;
// 放在某一页的模块里的话,另外两页 import 它 = 一个页面依赖另一个页面。

/** 装配只看类别表的这三格(页面的类别类型再宽也能喂进来,比如场馆页还带 `id`)。 */
export interface VenueTreeCategory {
  key: string;
  label: string;
  sortOrder: number;
}

/**
 * 树里的**父行**(一个一级类别)。三页共用的部分只有这四格 ——
 * 各页父行上那些**自己的统计**(场馆页的启用/禁用数、返水页的「几行没定价」、
 * 打码页的合计说明)不进这里,由 `extra` 回调各自喂,见下。
 *
 * ⚠️ **父行不带 `key` 字段**:三页的「场馆编码」列都是 `dataIndex: 'key'`,
 * 父行取到 undefined 才会显示「—」。塞一个 `cat:egame` 进去的话那一列会画出一个
 * 根本不存在的编码,而运营会拿它去别的表里对。行键由 `venueGroupRowKey` 给。
 *
 * ⚠️ **子行的字段名必须是 `children`**:antd 树形表格按它认子行
 * (`childrenColumnName` 的默认值)。另起一个名字的话表格画不出子行,而父行照常
 * 显示、也不报错 —— 表现就是「点开是空的厅」。
 */
export interface VenueTreeGroup<T> {
  kind: 'group';
  categoryKey: string;
  /** 类别表里的显示名;表里没有它、或名字是空的,回退成 key 本身(**不许显示空白**)。 */
  name: string;
  children: T[];
}

/**
 * 把场馆行装配成**树**:一级类别为父行,展开看这个厅下面的场馆。
 *
 * 🔴 承重的那条断言仍然是**「进去几行出来几行」**(`test/venueGroupSpec.test.ts`)。
 * 分组/装配最贵的失败不是排得难看,是某一行落进缝里从树上消失 —— 而页面看起来
 * 完全正常(其余行都在、也不报错),运营只会以为那一行还没建。三页各自的代价:
 * 场馆页 = 那一行看不见;返水页 = 那一行的价目从此没人配得到,而计提侧照样当它
 * 没定价、一分不发;打码页 = 那一行的打码贡献没人配得到,却仍按 100% 推进度。
 *
 * @param extra 父行上**这一页自己的**统计。不给就只有共用的四格 ——
 *   三页的字段并成一个大对象的话,每页都得判「这几格在我这页是不是空的」。
 */
export function buildVenueTree<T extends VenueGroupInput, X extends object = Record<string, never>>(
  rows: readonly T[],
  categories: readonly VenueTreeCategory[],
  extra?: (group: VenueGroup<T>) => X,
): (VenueTreeGroup<T> & X)[] {
  const order = new Map(categories.map((c) => [c.key, c.sortOrder]));
  const label = new Map(categories.map((c) => [c.key, c.label]));
  return groupVenuesByCategory(rows, order).map((g) => ({
    kind: 'group' as const,
    categoryKey: g.categoryKey,
    name: label.get(g.categoryKey) || g.categoryKey,
    children: g.rows,
    ...(extra ? extra(g) : ({} as X)),
  })) as (VenueTreeGroup<T> & X)[];
}
