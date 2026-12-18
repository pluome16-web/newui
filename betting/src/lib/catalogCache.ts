import type { Prisma } from '@prisma/client';
import { makeVersionedCache, invalidateOnWrite, type VersionedCache } from './versionedCache';

// 游戏目录与分类映射的缓存面(§3.3 面二/面三)。
//
// 两个面**共用一个版本键**:`publishedGameMeta` 的输出由分类映射合并而来 ——
// 版本键各一个的话,「改了分类名 → 分类面失效了、目录面还端着旧标签」这种
// 半新半旧状态会存在最长一个快照 TTL。任何目录类写入 bump 这一个键,两面一起重载。
//
// 面的实体(makeVersionedCache 实例)长在各自的读模块里(games.ts / gameCategories.ts),
// 本文件只放**共享的版本键与 bump 出口** —— bump 的调用方是 8 个后台路由 + 2 个同步任务,
// 它们不该 import 整个 games.ts(引用链太重,而且会把 server-only 拖进不该去的地方)。

export const CATALOG_VERSION_KEY = 'cache:catalog:version';

const registered: Array<VersionedCache<unknown>> = [];

/** 各读模块把自己的面登记进来,bump 时一起本地失效。 */
export function registerCatalogFace(face: VersionedCache<never>): void {
  registered.push(face as VersionedCache<unknown>);
}

// 结构性失效:目录类六张表任何写操作自动 bump(见 invalidateOnWrite 注释)——
// 8 个后台路由、平台目录同步任务、以及 E2E 的直写全部被覆盖,不存在"漏接的写侧"。
// ⚠️ **加了新的目录类表就要加进这张清单**。2026-08-28 实测漏过一次:
// `GameVendorOverride`(二级分类的显示名/排序/隐藏)当时不在清单里,于是后台改完之后
// 玩家端只靠快照 TTL 兜底 —— 表现是「改名和排序好像生效了、隐藏没生效」,
// 而真相是**三项都只是碰巧**:哪一项被看见取决于那一刻快照过没过期。
// 这类漏接不会报错,也不会稳定复现,只有把三项连着改一遍才撞得出来。
// ⚠️ 2026-08-29 又漏过一次:`ProviderGame` —— P2/P3 的停用/启用/退市与目录同步任务
// 全写这张表,而它不在清单里,于是「平台停用一款游戏」玩家端只靠 10s TTL 碰巧生效
//(实测:同进程连改两次 reason,第二次在 TTL 窗口内读到旧快照)。
// 它是整个目录的**货源表**,所有面都从它取货 —— 比清单里任何一张都更该在。
invalidateOnWrite(
  ['ProviderGame', 'GameCategory', 'TenantCategoryOverride', 'TenantGame', 'GameCatalog', 'GameCatalogCategory',
    'GameVendorOverride', 'GameSubCategory', 'GameSubCategoryMember', 'LotteryConfig'],
  () => bumpCatalogCache(),
);

/** 目录类写入(分类/覆盖/上架/彩种开关/平台目录同步)之后调:全实例 ≤2s 重载。
 *  漏接的写路径由 10s 绝对 TTL 兜底(见 versionedCache 头注释)。 */
export async function bumpCatalogCache(): Promise<void> {
  // 任一面 bump 写的都是同一个版本键;取第一个面执行,其余只需本地失效。
  const [first, ...rest] = registered;
  if (!first) return;
  await first.bump();
  for (const f of rest) f.invalidateLocal();
}

export async function bumpCatalogCacheInTx(tx: Prisma.TransactionClient): Promise<void> {
  const [first] = registered;
  if (!first) return;
  await first.bumpInTx(tx);
}

/** 事务提交后调(bumpInTx 无法顺带清本进程)。 */
export function invalidateLocalCatalogCache(): void {
  for (const f of registered) f.invalidateLocal();
}

/** 测试后门。 */
export function _clearCatalogCacheForTest(): void {
  for (const f of registered) f._clearForTest();
}

export { makeVersionedCache };
