import 'server-only';
import { prisma } from './prisma';
import { catalogMeta } from './games';
import type { CatalogAuditFacts } from './catalogAuditSpec';

/**
 * 游戏目录跨模块一致性核对的**取数层**(判据在 `catalogAuditSpec.ts`)。
 *
 * 为什么分两层、为什么需要这个核对,见 spec 文件头。一句话:2026-08-29 那轮盘点
 * 撞出的四个缺陷全是「两段各自都对、合起来漂了」,静态审查和守卫都看不见,
 * 只有真去查一遍数据才知道。
 *
 * ── 这一层的两条纪律 ──────────────────────────────────────────────────────
 * ① **只回事实,不下结论**(与 `ledgerAudit` 同形态)。「几条算出事」属于运维口径。
 * ② **每一类都回一个 `checked` 分母**。查错了范围、扫到 0 行的核对会永远绿 ——
 *    而绿得比真的没问题还理直气壮。判据层据此报「空转」。
 */
export async function runCatalogAudit(): Promise<CatalogAuditFacts> {
  const t0 = Date.now();

  // ── 一、三方游戏的状态位自洽 ─────────────────────────────────────────────
  // 五条都是**同一行内部**的约束,不跨表 —— 可以直接 count,不必拉全表。
  const [
    providerGamesChecked,
    missingAnchorMissing,
    disabledWithoutReason,
    enabledWithDisableTrace,
    delistedWithoutActor,
  ] = await Promise.all([
    prisma.providerGame.count(),
    // 对方已下架却没打时间锚 → 状态机卡在「维护中」升不上去。
    // **已人工确认退市的排除**:它们走完流程了,时间锚对它们没有意义。
    prisma.providerGame.count({
      where: { upstreamEnabled: false, missingSince: null, delistedAt: null },
    }),
    prisma.providerGame.count({ where: { enabled: false, disabledReason: null } }),
    // 启用了却还留着任一停用痕迹。三个字段是一起写、一起清的,任一残留都算。
    prisma.providerGame.count({
      where: {
        enabled: true,
        OR: [{ disabledReason: { not: null } }, { disabledAt: { not: null } }, { disabledBy: { not: null } }],
      },
    }),
    prisma.providerGame.count({ where: { delistedAt: { not: null }, delistedBy: null } }),
  ]);

  // ── 二、自建二级的成员关系 ───────────────────────────────────────────────
  // 这一条**必须跨表算**:成员行记的是「游戏 → 二级」,而「游戏的一级」要经
  // 三层解析(租户覆盖 → 平台指派 → 内置默认)才知道。SQL 写不动,拉出来在内存里比。
  //
  // 量级:成员行是手工指派出来的,总量很小(目前个位数)。拉全量安全。
  const members = await prisma.gameSubCategoryMember.findMany({
    select: {
      gameCode: true, tenantId: true,
      subCategory: { select: { parentCategoryId: true, tenantId: true } },
    },
  });

  // 侧不一致:成员行的 tenantId 与它所属二级的 tenantId 对不上。
  // schema 注释原话是「写入方保证一致」—— 也就是没有任何约束保证。
  const subMembersSideMismatch = members.filter(
    (m) => m.tenantId !== m.subCategory.tenantId,
  ).length;

  // 跨父孤儿:二级挂在 A 一级下,而游戏当前的生效一级是 B。
  //
  // **按侧分别解析**:平台侧的成员行比平台口径(不带 tenantId),租户侧的比
  // 那个租户的口径(带覆盖)。混用一套的话,租户用 TenantGame.categoryId
  // 改过一级的游戏会被误判成孤儿(而它对平台侧并不是)。
  const sides = [...new Set(members.map((m) => m.tenantId))];
  let subMembersOrphaned = 0;
  for (const side of sides) {
    const rows = members.filter((m) => m.tenantId === side);
    // 每一侧各解析一次目录。`catalogMeta(tenantId)` 的 categoryId 就是那一侧的生效值,
    // 与列表页、与费率解析读的是同一条链 —— 各写一遍谓词的话,这个核对本身
    // 就会成为第五个「两段各自都对」的例子。
    const meta = await catalogMeta(side ?? undefined, { includeHidden: true });
    const catOf = new Map(meta.map((g) => [g.code, g.categoryId]));
    for (const m of rows) {
      const eff = catOf.get(m.gameCode);
      // 目录里没有这款游戏(码变了/被删了):不算「跨父」,它是另一类问题,
      // 而这里报出来只会让人去查一个不存在的分类关系。
      if (eff === undefined) continue;
      if (eff !== m.subCategory.parentCategoryId) subMembersOrphaned++;
    }
  }

  // ── 三、分类指派的租户隔离 ───────────────────────────────────────────────
  // 平台指派(GameCatalogCategory)只能指向平台级分类;
  // 租户覆盖(TenantGame.categoryId)只能指向平台级或**它自己的**私有分类。
  const [platAssigns, tenantAssigns, categories] = await Promise.all([
    prisma.gameCatalogCategory.findMany({ select: { categoryId: true } }),
    prisma.tenantGame.findMany({
      where: { categoryId: { not: null } },
      select: { tenantId: true, categoryId: true },
    }),
    prisma.gameCategory.findMany({ select: { id: true, tenantId: true } }),
  ]);
  const ownerOf = new Map(categories.map((c) => [c.id, c.tenantId]));
  let categoryAssignsCrossTenant = 0;
  for (const a of platAssigns) {
    const owner = ownerOf.get(a.categoryId);
    // 指向一个不存在的分类:同样不算「穿隔离」,它是悬空引用 —— 另一类问题。
    // 报进这一格会让运营去查一个并不存在的租户。
    if (owner === undefined) continue;
    if (owner !== null) categoryAssignsCrossTenant++;
  }
  for (const a of tenantAssigns) {
    const owner = ownerOf.get(a.categoryId!);
    if (owner === undefined) continue;
    if (owner !== null && owner !== a.tenantId) categoryAssignsCrossTenant++;
  }

  return {
    subMembersChecked: members.length,
    subMembersOrphaned,
    subMembersSideMismatch,
    providerGamesChecked,
    missingAnchorMissing,
    disabledWithoutReason,
    enabledWithDisableTrace,
    delistedWithoutActor,
    categoryAssignsChecked: platAssigns.length + tenantAssigns.length,
    categoryAssignsCrossTenant,
    durationMs: Date.now() - t0,
  };
}
