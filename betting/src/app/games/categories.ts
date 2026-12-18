import type { LobbyGame } from '@/components/lobby/LobbySections';

// 分类的解析(租户覆盖→平台指派→内置默认)在服务端完成(src/lib/gameCategories.ts),
// 游戏数据到达前端时已带 categoryId/categoryLabel/categorySort。
// 这里只做纯展示层的分组/排序 helper(客户端安全,无 prisma 依赖)。

export interface CatDef { id: string; label: string; sortOrder: number }

const PC_NAV_ORDER = ['lottery', 'live', 'egame', 'sports', 'boardcard', 'fishing', 'inhouse'] as const;
const PC_NAV_LABELS: Record<(typeof PC_NAV_ORDER)[number], string> = {
  lottery: '彩票', live: '真人', egame: '电子', sports: '体育', boardcard: '棋牌', fishing: '捕鱼', inhouse: 'FGG专题游戏',
};

/** 只给电脑顶栏使用：原型内置类在前，其余分类保持运营设定的原有顺序。 */
export function pcNavCategories<T extends Pick<CatDef, 'label'> & { key: string | null }>(categories: T[]): T[] {
  const rank = new Map<string, number>(PC_NAV_ORDER.map((id, index) => [id, index]));
  return [...categories].sort((a, b) => {
    const ar = rank.get(a.key ?? '');
    const br = rank.get(b.key ?? '');
    if (ar !== undefined && br !== undefined) return ar - br;
    if (ar !== undefined) return -1;
    if (br !== undefined) return 1;
    return 0;
  });
}

export function pcNavLabel(category: Pick<CatDef, 'label'> & { key: string | null }): string {
  return PC_NAV_LABELS[category.key as keyof typeof PC_NAV_LABELS] ?? category.label;
}

export function categoryOf(g: Pick<LobbyGame, 'categoryId'>): string {
  return g.categoryId ?? '';
}

// 从游戏列表聚出分类楼层清单(按 sortOrder,再按 label 稳定排序)。
// 参数只取实际用到的三个字段(结构化而非 LobbyGame 整体):顶栏品类条在**服务端**
// 直接喂 CatalogGameMeta(没有 href),要求整个 LobbyGame 会逼调用方伪造字段。
export function buildCategoryList(
  games: Pick<LobbyGame, 'categoryId' | 'categoryLabel' | 'categorySort'>[],
): CatDef[] {
  const map = new Map<string, CatDef>();
  for (const g of games) {
    if (g.categoryId && !map.has(g.categoryId)) {
      map.set(g.categoryId, { id: g.categoryId, label: g.categoryLabel ?? g.categoryId, sortOrder: g.categorySort ?? 0 });
    }
  }
  return [...map.values()].sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label));
}

// 从「⚡ 原创」这类标签里取出打头的 emoji 当图标用(没有则返回 null)。
export function labelEmoji(label: string): string | null {
  const m = label.match(/^\p{Extended_Pictographic}[️‍]*/u);
  return m ? m[0] : null;
}
