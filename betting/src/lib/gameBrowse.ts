import 'server-only';
import { publishedGameMeta, gameHref } from './games';
import type { LobbyGame } from '@/components/lobby/LobbySections';
import { loadVendorOverrides, loadSubCategories, subCatOfGames } from './gameVendors';
import { maskLabelOf } from './gameStateSpec';
import { browseSlice, inHall, subChipCounts, ALL_HALL, SUB_PREFIX, type BrowseSlice, type HallDef, type SubChip } from './gameBrowseSpec';
export type { HallDef };
import { buildCategoryList, labelEmoji } from '@/app/games/categories';
import { loadCategoryMaps, categoryKeysById } from './gameCategories';
import { buildProviderList, provHall, providerLabel, mergeVendorDefs, PROV_PREFIX , type VendorOverride } from '@/app/games/providers';
import { fggPrototypeCatalog } from './fggPrototypeCatalog';

/**
 * 玩家端游戏浏览的**取数层**(服务端)。判定口径全在 `gameBrowseSpec.ts`(无 IO、有单测),
 * 这里只负责取数 + 调它 —— **不许在这里重写筛选**,否则左树的计数和右网格会各算各的。
 *
 * ── 这一层为什么存在 ──────────────────────────────────────────────────────
 * 2026-08-14 之前,玩家端把**整份目录**序列化进页面,让浏览器做搜索和铺网格。
 * 1000 款游戏时首页 665KB、游戏厅 1.41MB —— 而玩家首屏真正看得见的只有几十款。
 * 现在页面只带首屏那一页,搜索与「加载更多」走接口按需取。
 *
 * ⚠️ **本次修的是「下发给浏览器多少」,不是「服务端查了多少」。**
 * `publishedGameMeta` 仍然是一次性把该租户的目录全查出来再在内存里筛 ——
 * 它本来每次渲染就要跑(首页的楼层、分类、计数都靠它),这次没有让它变差,
 * 但也没有让它变好。真到几千款且访问量上来,该做的是把筛选下推到数据库,
 * 那是另一件事,别因为这条注释在这里就以为已经做了。
 */

/** 页面/接口共用的游戏形状(带落点 href)。 */
// `subCatId` **写进类型**,不靠展开时的隐式携带:类型里没有它的话,
// 中途任何一次 `.map()` 把它丢掉都不会报错,而胶囊会静默少一批(2026-08-28)。
export type BrowseGame = LobbyGame & { subCatId?: string | null };

/** 一次浏览请求的完整答复:本页游戏 + 总数 + 下一页起点。 */
export type BrowseResult = BrowseSlice<BrowseGame>;

async function catalogOf(tenantId: string, opts: { subCats?: boolean } = {}): Promise<BrowseGame[]> {
  // 自建二级的归属**在这里挂到每款游戏上**,而不是在判定层查库 ——
  // 判定层是纯函数(无 IO、有单测),把查库塞进去会让胶囊计数与网格各查各的。
  const [games, categoryMaps] = await Promise.all([publishedGameMeta(tenantId), loadCategoryMaps(tenantId)]);
  // This tenant's renamed cryptoindex hall is the FGG prototype demonstration.
  // Keep the original provider rows intact in the database; only replace their
  // player-facing catalogue entries when the tenant explicitly labels this hall FGG.
  const fggCategory = categoryMaps.byKey.get('cryptoindex');
  const showFggPrototype = fggCategory?.label.replace(/\s/g, '') === 'FGG专题游戏';
  const visibleGames = showFggPrototype
    ? games.filter((g) => g.categoryId !== fggCategory.id)
    : games;
  // 二级要按**这些游戏当前的一级**过滤,所以先拿 games、再查归属(不能并发)。
  // 首页楼层不按自建二级筛(`subCats: false`),省掉这一次查询;**其余的装配(href / 遮罩)仍是同一份**。
  const subCatOf = opts.subCats === false ? {} : await subCatOfGames(tenantId, visibleGames);
  const catalogue = visibleGames.map((g) => ({
    ...g,
    href: gameHref(g),
    subCatId: subCatOf[g.code] ?? null,
    // 遮罩文案在**取数层算好传下去**,组件不认识状态(判定散在两处必漂)。
    // 维护中 / 疑似退市 → 「维护中」;其余 → null(正常卡)。
    maskLabel: maskLabelOf(g),
  }));
  return showFggPrototype && fggCategory
    ? [...catalogue, ...fggPrototypeCatalog(fggCategory)]
    : catalogue;
}

/**
 * 首页楼层的取数入口(2026-09-20 亚洲版首页):**租户玩家可见的整份目录**(带 href / 遮罩 / 主推字段)。
 * 与游戏厅同一个 `catalogOf` —— 首页的厅清单、厂商清单、款数与游戏厅左树 / 顶栏品类条**同源**,
 * 各查各的形态是首页说「电子 128 款」而游戏厅翻到底只有 126。楼层只取橱窗那几款下发给浏览器(见 `buildHomeFloors` 的封顶)。
 */
export async function homeCatalog(tenantId: string): Promise<BrowseGame[]> {
  return catalogOf(tenantId, { subCats: false });
}

/**
 * 取一页。`hall` 省略 = 全部;`q` 非空 = 全站搜(忽略 hall,见 spec 里的说明)。
 */
export async function browseGames(
  tenantId: string,
  opts: { hall?: string; q?: string; sub?: string; offset?: number; limit?: number },
): Promise<BrowseResult> {
  return browseSlice(await catalogOf(tenantId), opts);
}

/**
 * 左树的厅清单 + 每厅计数。
 *
 * **计数必须与网格用同一个 `inHall`** —— 各写一遍的形态是左树说「老虎机 128 款」、
 * 玩家点进去翻到底只有 126 款,而两处代码单看都对。
 */
export function hallsOf(games: BrowseGame[], categoryKeys: Readonly<Record<string, string | null>> = {}): { halls: HallDef[]; provHalls: HallDef[] } {
  const halls: HallDef[] = [
    { id: ALL_HALL, label: '全部游戏', count: games.length, emoji: null, kind: 'all', iconKey: null },
    ...buildCategoryList(games).map((c) => ({
      id: c.id,
      label: c.label,
      count: games.filter((g) => inHall(g, c.id)).length,
      emoji: labelEmoji(c.label),
      kind: 'category' as const,
      iconKey: categoryKeys[c.id] ?? null,
    })),
  ];
  const provHalls: HallDef[] = buildProviderList(games).map((p) => ({
    id: provHall(p.id),
    label: p.label,
    count: games.filter((g) => inHall(g, provHall(p.id))).length,
    emoji: null,
    kind: 'provider' as const,
    iconKey: null,
  }));
  return { halls, provHalls };
}

/**
 * 游戏厅页(`/games` 与各分厅)一次要的全部东西:左树 + 首屏那一页。
 *
 * 首屏由服务端直出(不是打开页面再发一次请求)—— 否则玩家会先看到一片空白再闪出内容,
 * 而且搜索引擎和分享预览抓到的是空页。
 */
export async function hallPage(
  tenantId: string,
  hall: string,
  limit?: number,
): Promise<{ halls: HallDef[]; provHalls: HallDef[]; first: BrowseResult; chips: SubChip[] }> {
  const [games, vendorOverrides, subs, maps] = await Promise.all([
    catalogOf(tenantId), loadVendorOverrides(), loadSubCategories(tenantId), loadCategoryMaps(tenantId),
  ]);
  const subLabels = new Map(subs.map((x) => [x.id, x.label]));
  const { halls, provHalls } = hallsOf(games, categoryKeysById(maps));
  return { halls, provHalls, first: browseSlice(games, { hall, limit }), chips: chipsOf(games, hall, vendorOverrides, subLabels) };
}

/**
 * 厅内二级胶囊(2026-08-17 厂商×分类交叉):分类厅里切厂商、厂商厅里切分类。
 * 计数在纯层(subChipCounts,与网格同一个 inHall 合取);这里补 label 与顺序。
 *
 * ── 2026-08-28:厂商胶囊接上平台的二级覆盖 ─────────────────────────────────
 * 显示名 / 顺序 / 隐藏三项走 `mergeVendorDefs`(与后台同一份合并逻辑)。
 * **顺序从「款数倒序」改成「注册表顺序」** —— 不改的话后台那个「排序」输入框
 * 点得动、存得下、玩家端一点变化都没有,那正是本仓库反复出事的「假配置面」。
 * 分类胶囊(厂商厅里切分类)不受影响,仍按款数倒序。
 */
function chipsOf(games: BrowseGame[], hall: string, vendorOverrides: VendorOverride[], subLabels: Map<string, string>): SubChip[] {
  const counts = subChipCounts(games, hall);
  const catLabels = new Map(buildCategoryList(games).map((c) => [c.id, c.label]));
  const provIds = counts.filter((c) => c.id.startsWith(PROV_PREFIX)).map((c) => c.id.slice(PROV_PREFIX.length));
  const defs = mergeVendorDefs(provIds, vendorOverrides); // 已滤掉隐藏的、已按覆盖排好序
  const rank = new Map(defs.map((d, i) => [d.id, i]));
  const labelOf = new Map(defs.map((d) => [d.id, d.label]));
  return counts
    // 被平台隐藏的厂商**整枚胶囊消失**(它不在 defs 里)。游戏仍在本厅内,只是少一把刀。
    .filter((c) => !c.id.startsWith(PROV_PREFIX) || rank.has(c.id.slice(PROV_PREFIX.length)))
    .sort((a, b) => {
      const ra = a.id.startsWith(PROV_PREFIX) ? rank.get(a.id.slice(PROV_PREFIX.length)) : undefined;
      const rb = b.id.startsWith(PROV_PREFIX) ? rank.get(b.id.slice(PROV_PREFIX.length)) : undefined;
      if (ra !== undefined && rb !== undefined) return ra - rb;
      return b.count - a.count; // 分类胶囊维持款数倒序
    })
    .map(({ id, count }) => ({
    id,
    count,
    label: id.startsWith(PROV_PREFIX)
      ? (labelOf.get(id.slice(PROV_PREFIX.length)) ?? id.slice(PROV_PREFIX.length))
      // 自建二级的名字来自子分类表(与后台同源);查不到就退回 id,不隐藏这枚胶囊 ——
      // 隐藏的话玩家会发现「厅里 100 款,几枚胶囊加起来只有 80」。
      : id.startsWith(SUB_PREFIX) ? (subLabels.get(id.slice(SUB_PREFIX.length)) ?? id.slice(SUB_PREFIX.length))
      : (catLabels.get(id) ?? id),
  }));
}
