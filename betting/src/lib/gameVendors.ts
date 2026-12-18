import 'server-only';
import { prisma } from './prisma';
import { mergeVendorDefs, PROMOTED_VENDORS, type ProvDef, type VendorOverride } from '@/app/games/providers';
import { makeVersionedCache, registerCatalogFace, CATALOG_VERSION_KEY } from './catalogCache';
import type { TenantVendorImageMap } from './vendorImageSpec';

// 二级分类 = 游戏厂商(2026-08-28 用户拍板)的**服务端读侧**。
//
// ── 成员关系是算出来的,不存 ────────────────────────────────────────────────
// 「某个一级分类下有哪些厂商」由该分类里游戏的 `vendorCode ?? provider` 实时聚出。
// 存一份成员名单必然与实际漂开(游戏改了分类,名单还挂在旧分类下),而漂了没人会发现。
//
// ── 只有三项是存的:显示名 / 排序 / 隐藏 ──────────────────────────────────────
// 放在 `GameVendorOverride`,平台级、按厂商全局。默认值在 `PROVIDER_LABELS`(代码)。
//
// ⚠️ 覆盖表进**目录缓存的失效面**:改了排序或隐藏,玩家端的二级胶囊要跟着变。
// 不进的话,后台改完、玩家端最长一个 TTL 之后才生效,而那期间两边说的不是一件事。

const face = makeVersionedCache<VendorOverride[]>({
  name: 'vendors',
  versionKey: CATALOG_VERSION_KEY,
  load: async () => {
    const rows = await prisma.gameVendorOverride.findMany({
      select: { vendorKey: true, label: true, sortOrder: true, hidden: true, registered: true },
    });
    return rows;
  },
});
registerCatalogFace(face as never);

/** 平台的厂商覆盖(含被隐藏的 —— 后台要看得到才能取消隐藏)。 */
export function loadVendorOverrides(): Promise<VendorOverride[]> {
  // key 不带租户:这是平台级配置,全租户同一份(与 `GameCategory` 的平台行同理)。
  return face.get('platform');
}

/**
 * 本租户自传的厂商横幅图:分类 id → 厂商码 → imageId(2026-09-20 亚洲版首页,按分类各传各的)。
 *
 * **不进目录缓存面**:行数极少(一家一行、通常个位数),换图后玩家端应立即变;
 * 进缓存面就得把 `TenantVendorImage` 加进 `invalidateOnWrite` 的清单,而清单漏接过两次(见 `catalogCache.ts`)。
 * 与 `TenantGame.imageId` 一样按租户查,`tenantId` 只来自会话 / Host。
 */
export async function loadTenantVendorImages(tenantId: string): Promise<TenantVendorImageMap> {
  const rows = await prisma.tenantVendorImage.findMany({
    where: { tenantId },
    select: { categoryId: true, vendorKey: true, imageId: true },
  });
  // **按分类分组**(PO 2026-09-20 定「每个分类下单独上传」):同一家厂商在不同分类里的图互不相干
  const out: TenantVendorImageMap = {};
  for (const r of rows) (out[r.categoryId] ??= {})[r.vendorKey] = r.imageId;
  return out;
}

/** 一款游戏的厂商 key。**与定价键同源**(`vendorCode ?? provider`),自研没有厂商。 */
export function vendorKeyOf(g: { kind?: 'inhouse' | 'provider'; provider?: string | null }): string | null {
  if (g.kind === 'inhouse') return null;
  return g.provider || null;
}

export interface VendorNode extends ProvDef { count: number }

/**
 * 一级 → 二级树。`games` 传什么范围就按什么范围算 ——
 * 平台后台传全目录、租户后台传自己的、玩家端传已上架的,三处各自的数才对得上自己那一面。
 *
 * **已提升为一级分类的供应商不进二级**(`PROMOTED_VENDORS`,如 cryptogame):
 * 它已经有自己的一级厅了,再在二级里出现就是同一入口一屏两处。
 */
export function vendorTree(
  games: Array<{ categoryId?: string; kind?: 'inhouse' | 'provider'; provider?: string | null }>,
  overrides: VendorOverride[],
): Map<string, VendorNode[]> {
  const byCat = new Map<string, Map<string, number>>();
  for (const g of games) {
    const cat = g.categoryId ?? '';
    const v = vendorKeyOf(g);
    if (!v || PROMOTED_VENDORS.has(v)) continue;
    const m = byCat.get(cat) ?? new Map<string, number>();
    m.set(v, (m.get(v) ?? 0) + 1);
    byCat.set(cat, m);
  }
  const out = new Map<string, VendorNode[]>();
  for (const [cat, m] of byCat) {
    // 合并覆盖会**滤掉被隐藏的**,所以计数要在合并之后按剩下的 key 取。
    const defs = mergeVendorDefs([...m.keys()], overrides);
    out.set(cat, defs.map((d) => ({ ...d, count: m.get(d.id) ?? 0 })));
  }
  return out;
}

// ── 自建二级(2026-08-28 用户拍板「手动添加二级分类」)──────────────────────
//
// 与厂商二级**并列但不同源**:厂商是算出来的,自建是手工建 + 手工指派。
// 两者在界面上同处一个展开面,但**永远分成两段** —— 混在一起之后,
// 「这一行为什么是 0 款」会有两种完全不同的答案(厂商:游戏还没同步;自建:还没指派)。

export interface SubCatNode {
  id: string;
  label: string;
  sortOrder: number;
  /** null = 平台建的;非空 = 该租户私有 */
  tenantId: string | null;
  count: number;
}

/**
 * 某一侧看得见的自建二级 + 每个的成员数。
 *
 * `tenantId` 传 null = 平台视角(只看平台建的);传租户 id = 该租户视角
 * (平台建的 + 自己建的,**看不到别家的**)。这与一级分类同一条隔离规则。
 */
export async function loadSubCategories(tenantId: string | null): Promise<SubCatNode[]> {
  const where = tenantId === null
    ? { tenantId: null }
    : { OR: [{ tenantId: null }, { tenantId }] };
  const rows = await prisma.gameSubCategory.findMany({
    where,
    select: {
      id: true, label: true, sortOrder: true, tenantId: true, parentCategoryId: true,
      _count: { select: { members: true } },
    },
    orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
  });
  return rows.map((r) => ({
    id: r.id, label: r.label, sortOrder: r.sortOrder, tenantId: r.tenantId, count: r._count.members,
    parentCategoryId: r.parentCategoryId,
  })) as Array<SubCatNode & { parentCategoryId: string }>;
}

/**
 * 游戏码 → 它所属的自建二级 id(按该侧的可见范围)。用于列表页回显。
 *
 * ⚠️ **只认挂在这款游戏当前一级分类下的二级**(2026-08-29 修)。
 *
 * 二级脱离一级没有意义(见 `GameSubCategory.parentCategoryId` 的注释),但成员关系
 * 是**存下来的**,而一级分类可以事后改 —— 骰子原本是「彩票 · 测试彩票」,
 * 运营把它移到「原创」之后,那条成员行还在,于是列表显示「原创 / 测试彩票」,
 * 而测试彩票根本不在原创下面(用户实机撞到)。
 *
 * 写侧已经会在改一级时清掉失配的成员行(`dropOrphanSubCatMembers`),这里再滤一道
 * 是因为有一种**写侧够不着**的漂移:平台把游戏放进平台二级,某个租户又用
 * `TenantGame.categoryId` 把这款游戏的一级改到别处 —— 那条平台成员行不该被这个租户删,
 * 但对这个租户就是失配的。两侧各自成立,只有读的时候才知道。
 *
 * `games` 是**必填**的:签名上要不出这个参数,少传一个就退回旧行为且不报错。
 */
export async function subCatOfGames(
  tenantId: string | null,
  games: Array<{ code: string; categoryId?: string | null }>,
): Promise<Record<string, string>> {
  const rows = await prisma.gameSubCategoryMember.findMany({
    where: tenantId === null ? { tenantId: null } : { OR: [{ tenantId: null }, { tenantId }] },
    select: { gameCode: true, subCategoryId: true, tenantId: true, subCategory: { select: { parentCategoryId: true } } },
  });
  const catOf = new Map(games.map((g) => [g.code, g.categoryId ?? null]));
  const keep = rows.filter((r) => catOf.get(r.gameCode) === r.subCategory.parentCategoryId);
  const out: Record<string, string> = {};
  // 租户自己的**覆盖**平台的(与一级同规则)—— 先铺平台的,再用租户的盖。
  for (const r of keep.filter((x) => x.tenantId === null)) out[r.gameCode] = r.subCategoryId;
  for (const r of keep.filter((x) => x.tenantId !== null)) out[r.gameCode] = r.subCategoryId;
  return out;
}

/**
 * 改完一级分类后,把**落在别的一级下面**的自建二级成员行清掉。返回清掉的款数。
 *
 * 为什么是删而不是留着让读侧滤掉:`GameSubCategory` 的成员数是直接 `_count` 出来的,
 * 留着的话「测试彩票 1 款」和列表里一款都没有会同时出现在同一个页面上,
 * 而这正是 `GameVendorOverride` 头注释里点名要避免的形态(「0 款有两种答案」)。
 *
 * **只删本侧的**(`tenantId` 精确匹配):租户改自己的一级分类,删不到平台那条成员行。
 * 那种跨侧失配由 `subCatOfGames` 的读侧过滤兜住。
 *
 * @param catOfGame 游戏码 → 这次写完之后它**生效的**一级分类 id
 */
export async function dropOrphanSubCatMembers(
  tenantId: string | null, catOfGame: Map<string, string>,
): Promise<number> {
  const codes = [...catOfGame.keys()];
  if (codes.length === 0) return 0;
  const rows = await prisma.gameSubCategoryMember.findMany({
    where: { tenantId, gameCode: { in: codes } },
    select: { id: true, gameCode: true, subCategory: { select: { parentCategoryId: true } } },
  });
  const orphans = rows.filter((r) => r.subCategory.parentCategoryId !== catOfGame.get(r.gameCode));
  if (orphans.length === 0) return 0;
  await prisma.gameSubCategoryMember.deleteMany({ where: { tenantId, id: { in: orphans.map((o) => o.id) } } });
  return orphans.length;
}
