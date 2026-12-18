// 租户对**平台分类**的本站表现覆盖 —— 纯判定口径,无 IO、无 server-only。
//
// 为什么单独成文件:`gameCategories.ts` 顶部有 `import 'server-only'`,在 `tsx --test` 下
// import 会让整个测试文件中止(本项目曾有 14 个测试文件因此零覆盖,而汇总只报 fail 数、
// 看不出来)。决定「玩家看到什么名字 / 哪些厅还在」的判定必须能被真正跑到。
//
// 口径三条:
// ① 覆盖**只对平台分类生效**(tenantId === null)。租户自己的私有分类直接改本体,
//    不走覆盖表 —— 否则同一个名字有两个写入点,迟早漂。
// ② `label` / `sortOrder` 为空表示**该项不覆盖**,不是"覆盖成空"。空白串按未覆盖处理,
//    否则运营手滑清空会得到一个没有名字的厅。
// ③ 覆盖排序后必须**重排**,否则改了 sortOrder 而顺序不变(调用方拿到的是有序数组)。

export interface CategoryRow {
  id: string;
  tenantId: string | null;
  key: string | null;
  label: string;
  sortOrder: number;
  createdAt: Date;
}

export interface CategoryOverrideRow {
  categoryId: string;
  label: string | null;
  sortOrder: number | null;
  hidden: boolean;
  /** 只管首页:true = 首页楼层不列这个厅(顶栏 / 游戏厅 / 下注都照常)。缺省 = false。 */
  homeHidden?: boolean;
}

export interface MergedCategories {
  categories: CategoryRow[];
  /** 本站隐藏的分类 id —— 浏览面剔除其游戏,访问/下注面一律拒绝。 */
  hiddenIds: Set<string>;
  /**
   * 首页不列的分类 id(2026-09-20 亚洲版首页)。**与 `hiddenIds` 是两件事**:
   * 那个是整站隐藏(游戏对玩家消失),这个只是「首页楼层不放它」。
   * 口径④:**平台分类与租户自建分类都认** —— 前三项覆盖只对平台分类生效(口径①,避免同一个名字两个写入点),
   * 但「首页要不要列它」是本站的展示决定、自建分类没有别处可存这一位,也不存在两个写入点的问题。
   */
  homeHiddenIds: Set<string>;
}

/**
 * 把租户覆盖套到平台分类上,返回重排后的清单与隐藏集合。
 * 无覆盖行时返回的内容与输入等价(除了同一份排序规则),即"完全跟随平台"。
 */
export function applyCategoryOverrides(
  categories: CategoryRow[],
  overrides: CategoryOverrideRow[],
): MergedCategories {
  const byCategory = new Map(overrides.map((o) => [o.categoryId, o]));
  const hiddenIds = new Set<string>();
  const known = new Set(categories.map((c) => c.id));
  // 只认**存在的**分类:覆盖行指向一个已不在清单里的分类(被删 / 不属于本租户视野)不产生任何效果。
  const homeHiddenIds = new Set(overrides.filter((o) => o.homeHidden === true && known.has(o.categoryId)).map((o) => o.categoryId));

  const merged = categories.map((c) => {
    // 只有平台分类可被覆盖(见口径①)
    if (c.tenantId !== null) return c;
    const o = byCategory.get(c.id);
    if (!o) return c;
    if (o.hidden) hiddenIds.add(c.id);
    const label = o.label !== null && o.label.trim() !== '' ? o.label : c.label;
    const sortOrder = o.sortOrder !== null ? o.sortOrder : c.sortOrder;
    return { ...c, label, sortOrder };
  });

  // 覆盖可能改了 sortOrder,必须重排(见口径③);同序按建行时间稳定排,与 DB 的 orderBy 一致
  merged.sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.getTime() - b.createdAt.getTime());

  return { categories: merged, hiddenIds, homeHiddenIds };
}
