import 'server-only';
import { prisma } from './prisma';
import { tenantCategoryKey } from './categoryKeySpec';

// 给**自建一级分类**补稳定标识的回填(战役 T02 · 根因修,裁决 D-21)。
// 口径在纯层 `categoryKeySpec.ts`(那里也写着「为什么要补」与「补了会碰倒什么」)。
//
// ── 三条性质,照着它判断能不能重跑 ────────────────────────────────────────
// ① **幂等**:只写 `key IS NULL` 的行,已有标识的一律不动。反复跑没有副作用。
// ② **不覆盖已有标识**:标识一旦生成就是费率网格、结算模式、打码贡献三块配置的键
//    (schema 里 `RebateVenue.key` 那段注释),改它等于把配置对应的格子丢掉,而且不报错。
// ③ **平台自建的分类同样要补**:那类行 `tenantId` 也是 null(与内置分类同形),
//    只是没有 key。只按 `tenantId != null` 筛的话会漏掉它们,而漏掉的表现是
//    那个分类下的游戏在场馆模型里永远未归属 —— 不返水、打码 0%,静默。
//
// ── 为什么它同时挂在同步任务上,而不是只有一条手工命令 ────────────────────
// 「人必须记得跑一次」这一步的失败形态一律是静默失效(交接文档 §3 那一整节讲的就是它)。
// 自动建行的扫描本来每天都要读一遍分类表,顺手把缺的标识补上,成本是零,
// 于是**新租户今天建的分类,明天的同步就自己接上了**,不依赖任何人记得。
// 手工命令仍然保留(`scripts/category-key-backfill.ts`),用于上线当天立刻补齐。

export interface CategoryKeyBackfill {
  /** 这一轮补了多少行(已经有标识的不计)。 */
  filled: number;
  /** 补完之后仍然没有标识的行数。**必须是 0** —— 非 0 说明有写入失败被吞了。 */
  stillEmpty: number;
}

/**
 * 给所有没有稳定标识的一级分类补上 `t_<id>`。
 *
 * 隔离:这是**跨租户的全局维护动作**,登记在 `crossTenantSweeps.ts`。
 * 它只按 `key IS NULL` 取行、只写那些行自己的 `key` 列,不读任何租户的业务数据,
 * 结果只进任务摘要 —— 不存在跨租户可见面。
 *
 * 缓存:`GameCategory` 在 `catalogCache.invalidateOnWrite` 的清单里,
 * 写一次就会自动 bump 目录版本,这里**不需要**再手工失效(手工再 bump 一次不会错,
 * 但会让「谁负责失效」变成两处)。
 */
export async function backfillCategoryKeys(): Promise<CategoryKeyBackfill> {
  // cross-tenant: 见 crossTenantSweeps.ts 的登记(backfillCategoryKeys / gameCategory)
  const pending = await prisma.gameCategory.findMany({
    where: { key: null },
    select: { id: true },
  });
  let filled = 0;
  for (const c of pending) {
    // 逐行 update(不用 updateMany):标识由 id 算出来,每行的值都不同。
    await prisma.gameCategory.update({ where: { id: c.id }, data: { key: tenantCategoryKey(c.id) } });
    filled++;
  }
  // 收尾自检:不许「跑完了」就当成「补齐了」(逐行写里任何一次静默失败都会留下 null)。
  // cross-tenant: 同上登记
  const stillEmpty = await prisma.gameCategory.count({ where: { key: null } });
  return { filled, stillEmpty };
}
