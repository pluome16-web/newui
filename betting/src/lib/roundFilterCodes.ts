import 'server-only';
import { listTenantGames } from './games';
import { subCatOfGames, loadSubCategories } from './gameVendors';
import { matchesAdminQuery, subKeyOf, vendorAxisApply, vendorAxisOptions, providerCounts, subCounts } from './adminGameListSpec';

/**
 * 注单页的**目录面**:一次目录解析,既产出筛选要用的游戏码集合,也产出列上要显示的
 * 一级/二级分类,还产出两个下拉的选项。
 *
 * ── 为什么必须是同一次 ────────────────────────────────────────────────────
 * 筛选与显示各算一套的形态是:列里写「老虎机」、按「老虎机」筛却筛不出这一行,
 * 而两处代码单看都对。所以命中判定**直接调游戏上架页那个 `matchesAdminQuery`**,
 * 二级归属直接调 `subKeyOf` —— 注单页一个谓词都不自己写。
 *
 * ⚠️ 三方流水的 `gameCode` 三家钱包都在写,但**早期存量行可能为空**:那些局
 * 按分类/游戏名筛选时命不中,只在「全部」里出现。研发阶段的存量是测试数据,不回填。
 */

export interface RoundCatalogFacet {
  /**
   * 命中筛选的游戏码;`null` = **没有目录类条件,不要筛**。
   *
   * 区分 `null` 与 `[]` 是承重的:空数组表示"筛了但一款都没命中",此时结果必须是空列表;
   * 回落成"不筛"的话运营会看到全部注单,而他以为自己正在看某个分类。
   */
  codes: string[] | null;
  /** 游戏码 → 列上要显示的东西。 */
  meta: Map<string, { name: string; categoryId: string; categoryLabel: string; subId?: string; kind: 'inhouse' | 'provider'; provider?: string }>;
  /** 一级分类下拉的选项(只列目录里真的有游戏的那些)。 */
  categoryOptions: Array<{ value: string; label: string }>;
  /** 合并轴(厂商 / 自建二级)下拉的两组选项。**不带计数** —— 那个数是"多少款游戏",
   *  放在注单页会被读成"多少局"。 */
  vendorOptions: { vendors: Array<{ value: string; label: string }>; subs: Array<{ value: string; label: string }> };
  /** 二级分类的完整清单,给 `SubCatCell` 回显用。 */
  subCats: Array<{ id: string; label: string; tenantId: string | null }>;
}

export async function loadRoundCatalogFacet(
  tenantId: string,
  filter: { category?: string; vendorAxis?: string; game?: string },
): Promise<RoundCatalogFacet> {
  const games = await listTenantGames(tenantId);
  const [subOf, subCats] = await Promise.all([
    subCatOfGames(tenantId, games),
    loadSubCategories(tenantId),
  ]);

  const axis = vendorAxisApply(filter.vendorAxis || 'all');
  const hasCatalogFilter = !!(filter.category || filter.game || axis.provider !== 'all' || axis.sub !== 'all');

  const codes = hasCatalogFilter
    ? games
        .filter((g) => matchesAdminQuery(
          g,
          { q: filter.game || undefined, category: filter.category || 'all', provider: axis.provider, sub: axis.sub },
          subOf,
        ))
        .map((g) => g.code)
    : null;

  const meta = new Map<string, RoundCatalogFacet['meta'] extends Map<string, infer V> ? V : never>();
  for (const g of games) {
    meta.set(g.code, {
      name: g.name,
      categoryId: g.categoryId,
      categoryLabel: g.categoryLabel,
      // `subKeyOf` 对"厂商派生"的二级返回 `v:<厂商>`;`SubCatCell` 要的是自建二级的 id,
      // 厂商那一半它自己按 kind/provider 判。所以只把**自建**的 id 传下去。
      subId: subOf[g.code],
      kind: g.kind,
      provider: g.provider,
    });
  }

  // 一级分类选项:目录里出现过的分类,按目录自己的排序。
  const catSeen = new Map<string, { label: string; sort: number }>();
  for (const g of games) {
    if (!catSeen.has(g.categoryId)) catSeen.set(g.categoryId, { label: g.categoryLabel, sort: g.categorySort });
  }
  const categoryOptions = [...catSeen.entries()]
    .sort((a, b) => a[1].sort - b[1].sort || a[1].label.localeCompare(b[1].label))
    .map(([value, v]) => ({ value, label: v.label }));

  // 合并轴选项与游戏上架页**同一个函数**产出(各拼一份的形态是同一个筛选条在两页里列得不一样)。
  const axisOpts = vendorAxisOptions(
    providerCounts(games, {}, subOf),
    subCounts(games, {}, subOf),
    subCats,
  );

  return {
    codes,
    meta,
    categoryOptions,
    vendorOptions: {
      vendors: axisOpts.vendors.map((o) => ({ value: o.value, label: o.label })),
      subs: axisOpts.subs.map((o) => ({ value: o.value, label: o.label })),
    },
    subCats: subCats.map((s) => ({ id: s.id, label: s.label, tenantId: s.tenantId })),
  };
}

/** 供守卫与测试引用:二级归属的判定只有一处。 */
export { subKeyOf };
