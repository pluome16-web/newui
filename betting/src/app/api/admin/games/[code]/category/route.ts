import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { hasPermission } from '@/lib/adminSession';
import { writeAudit } from '@/lib/audit';
import { isKnownGameCode, ensureTenantGames, catalogMeta } from '@/lib/games';
import { dropOrphanSubCatMembers } from '@/lib/gameVendors';
import { realignVenuesAfterCategoryChange } from '@/lib/venues';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 游戏→分类 指派(镜像 [code]/image 路由的双角色模式):
//   平台(tenants.manage)→ 写 GameCatalogCategory(必须指向平台级分类,全租户生效)
//   租户(games.manage)  → 写 TenantGame.categoryId(可指向平台分类或本租户私有分类)
// DELETE = 清除:平台回退内置默认;租户回退跟随平台。
//
// ⚠️ **改一级要连带清掉失配的自建二级**(2026-08-29 修):二级挂在某个一级下,
//    游戏换了一级之后原来那条成员行就跨父了 —— 界面显示「原创 / 测试彩票」,
//    而测试彩票在彩票下面;更深的一处是**计费按那个二级的档走**。
//    `dropOrphanSubCatMembers` 只删本侧的,清除(DELETE)那一支同样要走,
//    因为回退后的默认分类也可能跟二级的父不一致。
//
// ⚠️ **改一级还要把单游戏场馆行的一级对回去**(战役 T06,2026-09-09):
//    `g:<码>` 那一行记着建行那天的一级,占位判据只看游戏码,所以改完分类它**不会自愈** ——
//    一级对不上 = 那一款**永久未归属**(不返水、打码 0%、经验也不涨),而且完全静默。
//    此前唯一的触发点是聚合商目录同步(24 小时一次,未配 EliteHubz 的实例根本不跑)。
//    **两条改分类的路都要接**(单款这条 + `category/bulk`),只接一条的形态是
//    「单款改了会自愈、批量改了不会」,而两处代码单看都对。
//    对齐逻辑**只有一份**(`venues.realignGameVenueRows`),这里只是触发点。

const schema = z.object({ categoryId: z.string().min(1) });

export async function PUT(req: Request, { params }: { params: { code: string } }) {
  try {
    const { operator, isPlatform } = await adminScope();
    if (!hasPermission(operator, isPlatform ? 'tenants.manage' : 'games.manage')) return jsonError('无权限', 403);
    const gameCode = decodeURIComponent(params.code);
    if (!(await isKnownGameCode(gameCode))) return jsonError('未知游戏', 404);
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');

    const category = await prisma.gameCategory.findUnique({ where: { id: parsed.data.categoryId } });
    if (!category) return jsonError('分类不存在', 404);

    if (isPlatform) {
      if (category.tenantId !== null) return jsonError('平台指派只能使用平台级分类', 400);
      await prisma.gameCatalogCategory.upsert({
        where: { gameCode },
        create: { gameCode, categoryId: category.id },
        update: { categoryId: category.id },
      });
      const dropped = await dropOrphanSubCatMembers(null, new Map([[gameCode, category.id]]));
      // 平台指派对**所有没自己覆盖的租户**生效,所以对齐要跑全部租户(见函数注释)。
      const realign = await realignVenuesAfterCategoryChange({ platform: true }, [gameCode]);
      await writeAudit({ tenantId: null, actorLabel: operator.email, action: 'game.category_assign', targetType: 'game', targetId: gameCode, metadata: { categoryId: category.id, subCatCleared: dropped, venueRealigned: realign.realigned, venueRealignFailed: realign.failed } });
      return jsonOk({ gameCode, categoryId: category.id, subCatCleared: dropped, venueRealigned: realign.realigned, venueRealignFailed: realign.failed });
    } else {
      const tenantId = operator.tenantId!;
      // 租户可用:平台分类 或 自己的私有分类;他租户的分类一律拒绝(隔离)。
      if (category.tenantId !== null && category.tenantId !== tenantId) return jsonError('分类不存在', 404);
      await ensureTenantGames(tenantId);
      await prisma.tenantGame.update({
        where: { tenantId_gameCode: { tenantId, gameCode } },
        data: { categoryId: category.id },
      });
      const dropped = await dropOrphanSubCatMembers(tenantId, new Map([[gameCode, category.id]]));
      const realign = await realignVenuesAfterCategoryChange({ tenantId }, [gameCode]);
      await writeAudit({ tenantId, actorLabel: operator.email, action: 'game.category_override', targetType: 'game', targetId: gameCode, metadata: { categoryId: category.id, subCatCleared: dropped, venueRealigned: realign.realigned, venueRealignFailed: realign.failed } });
      return jsonOk({ gameCode, categoryId: category.id, subCatCleared: dropped, venueRealigned: realign.realigned, venueRealignFailed: realign.failed });
    }
  } catch (e) {
    return handleError(e);
  }
}

export async function DELETE(_req: Request, { params }: { params: { code: string } }) {
  try {
    const { operator, isPlatform } = await adminScope();
    if (!hasPermission(operator, isPlatform ? 'tenants.manage' : 'games.manage')) return jsonError('无权限', 403);
    const gameCode = decodeURIComponent(params.code);

    const tenantId = isPlatform ? null : operator.tenantId!;
    if (isPlatform) {
      await prisma.gameCatalogCategory.deleteMany({ where: { gameCode } });
    } else {
      await prisma.tenantGame.updateMany({ where: { tenantId: tenantId!, gameCode }, data: { categoryId: null } });
    }
    // 回退后**生效的**一级分类要重新读一遍(而不是假设它没变)—— 清除本身就是一次改分类。
    // includeHidden:停用中的游戏也能清分类(列表里看得见它),回读不带的话
    // `after` 是 undefined → 失配的二级成员行漏清(读侧兜得住显示,但行留着)。
    const after = (await catalogMeta(tenantId ?? undefined, { includeHidden: true })).find((g) => g.code === gameCode);
    const dropped = after ? await dropOrphanSubCatMembers(tenantId, new Map([[gameCode, after.categoryId]])) : 0;
    // 清除也是一次改分类(回退后的一级往往就是另一个),所以同样要对齐。
    const realign = await realignVenuesAfterCategoryChange(
      isPlatform ? { platform: true } : { tenantId: tenantId! }, [gameCode],
    );
    await writeAudit({
      tenantId, actorLabel: operator.email,
      action: isPlatform ? 'game.category_clear' : 'game.category_override_clear',
      targetType: 'game', targetId: gameCode,
      metadata: { subCatCleared: dropped, venueRealigned: realign.realigned, venueRealignFailed: realign.failed },
    });
    return jsonOk({ gameCode, subCatCleared: dropped, venueRealigned: realign.realigned, venueRealignFailed: realign.failed });
  } catch (e) {
    return handleError(e);
  }
}
