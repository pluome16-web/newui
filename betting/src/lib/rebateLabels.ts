import 'server-only';
import { prisma } from './prisma';
import { GAME_META } from '@/games/registry';
import { knownProviderLabel } from '@/app/games/providers';
import { loadCategoryMaps } from './gameCategories';
import { loadVendorOverrides } from './gameVendors';
import { GAME_ROW_PREFIX, EMPTY_NAME_BOOK, type RebateNameBook } from './rebateLabelSpec';

// 返水分组键 → 显示名的**名册装配**(取数那一半;查的那一半在纯层 `rebateLabelSpec`)。
//
// 拆成两个文件是因为本仓库的既有教训:决定玩家看到什么的判定,长在带 `server-only`
// 的文件里就等于**零单测且不报错**(`tsx --test` 下 import 会让整个测试文件中止)。
// 所以取数留在这边,判定放纯层。

/**
 * 装配这一页要用到的名册。**只查用得上的那些 key**(游戏名按码点查)。
 *
 * 隔离:分类与自建二级都按 `tenantId` 取(平台的 + 本租户的,看不到别家);
 * 厂商覆盖是平台级配置,全租户同一份。
 *
 * 任何一段取数失败都只让那一档回落到裸键/快照,**不整页失败** ——
 * 这一页的主体是钱,名字查不动不该把余额一起打没。
 */
export async function loadRebateNames(tenantId: string, keys: Iterable<string>): Promise<RebateNameBook> {
  const wanted = new Set<string>();
  for (const k of keys) {
    if (!k || k === 'default') continue;
    wanted.add(k.startsWith(GAME_ROW_PREFIX) ? k.slice(GAME_ROW_PREFIX.length) : k);
  }
  if (wanted.size === 0) return EMPTY_NAME_BOOK;

  const [maps, subcatRows, overrides, providerGames] = await Promise.all([
    loadCategoryMaps(tenantId).catch(() => null),
    prisma.gameSubCategory.findMany({
      where: { id: { in: [...wanted] }, OR: [{ tenantId: null }, { tenantId }] },
      select: { id: true, label: true },
    }).catch(() => []),
    loadVendorOverrides().catch(() => []),
    prisma.providerGame.findMany({
      where: { code: { in: [...wanted] } },
      select: { code: true, name: true },
    }).catch(() => []),
  ]);

  const book: RebateNameBook = { categories: {}, vendors: {}, subcats: {}, games: {} };
  for (const c of maps?.categories ?? []) if (c.key) book.categories[c.key] = c.label;
  for (const r of subcatRows) book.subcats[r.id] = r.label;

  const ovLabel = new Map(overrides.map((o) => [o.vendorKey, o.label]));
  for (const k of wanted) {
    // 平台改过的名字赢,回落 `providers.ts` 的注册表。**不认识就不进名册** ——
    // 进了(哪怕是 key→key)就会把兜底链堵死,见 `knownProviderLabel` 的注释。
    // 被「隐藏」的厂商照样要有名字:隐藏只管二级导航里出不出现,不影响已发生的流水。
    const label = ovLabel.get(k) ?? knownProviderLabel(k);
    if (label) book.vendors[k] = label;
  }

  for (const g of GAME_META) if (wanted.has(g.code)) book.games[g.code] = g.name;
  for (const g of providerGames) book.games[g.code] = g.name;

  return book;
}
