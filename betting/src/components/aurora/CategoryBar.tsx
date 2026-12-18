import { resolveTenant } from '@/lib/tenant';
import { publishedGameMeta } from '@/lib/games';
import { categoryKeysById, loadCategoryMaps } from '@/lib/gameCategories';
import { buildCategoryList } from '@/app/games/categories';
import { CategoryBarClient, type CatEntry } from './CategoryBarClient';

// 顶栏行二的服务端外壳。
//
// 品类清单**由租户实际上架的游戏解析出来**,绝不硬编码分类名:
//  · 硬编码会让玩家点进一个空厅(该租户根本没上架这个品类的游戏);
//  · 平台与租户都能自定义分类(GameCategory 表),写死等于新分类永远进不了导航。
// 判据:某分类下的游戏全部下架 → 该厅从导航消失。
//
// publishedGameMeta 已用 React cache 按请求去重,大厅页在同一次渲染里再调不会重复查库。
export async function CategoryBar() {
  return <CategoryBarClient cats={await loadCategoryEntries()} />;
}

/** 品类清单(与顶栏同源、同序)。电脑端外壳 `PcNav` / `PcFooter` 也读这一份(PRD 2026-09-23-pc-nfgg-desktop),不另算。 */
export async function loadCategoryEntries(): Promise<CatEntry[]> {
  const tenant = await resolveTenant();
  if (!tenant) return [];
  const [games, maps] = await Promise.all([publishedGameMeta(tenant.id), loadCategoryMaps(tenant.id)]);
  const keysById = categoryKeysById(maps);
  return buildCategoryList(games).map((c) => ({
    id: c.id,
    key: keysById[c.id] ?? null,
    label: c.label,
    count: games.filter((g) => g.categoryId === c.id).length,
  }));
}
