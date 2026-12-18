import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { hasPermission } from '@/lib/adminSession';
import { writeAudit } from '@/lib/audit';
import { catalogMeta, listTenantGames } from '@/lib/games';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 把**勾选的一批游戏**指派到某个自建二级(2026-08-28,复用「批量归类」那套勾选)。
//
// 三条口径与平台的批量归类一致(见 `games/category/bulk/route.ts`),别在改动时抹掉:
// ① **只收显式游戏码,不收筛选条件** —— 勾了 20 款和筛出 399 款两种理解并存必出事故;
// ② 游戏码必须来自**本侧看得见的目录**(平台=全目录,租户=自己的);
// ③ 二级必须是**本侧维护的**,租户拿到平台建的 id 也指派不了;
// ④ 游戏的**一级分类必须就是这个二级挂着的那个一级** —— 不匹配的整款跳过并回报。
//
// ⚠️ 唯一约束是 `(tenantId, gameCode)`:指派会**顶掉这些游戏原来的自建二级**,不是叠加。
//    回执里把「顶掉了几款」单独回给运营 —— 静默改归属是最坏形态。

const schema = z.object({
  // `null` = 从自建二级里移出(回落到厂商/一级档)。
  subCategoryId: z.string().min(1).nullable(),
  gameCodes: z.array(z.string().min(1)).min(1).max(2000),
});

export async function POST(req: Request) {
  try {
    const { operator, isPlatform } = await adminScope();
    if (!hasPermission(operator, isPlatform ? 'tenants.manage' : 'games.manage')) return jsonError('无权限', 403);
    const tenantId = isPlatform ? null : operator.tenantId!;
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const { subCategoryId } = parsed.data;

    let parentCategoryId: string | null = null;
    if (subCategoryId) {
      const sub = await prisma.gameSubCategory.findUnique({ where: { id: subCategoryId }, select: { tenantId: true, label: true, parentCategoryId: true } });
      if (!sub || sub.tenantId !== tenantId) return jsonError('二级分类不存在,或不由你维护', 404);
      parentCategoryId = sub.parentCategoryId;
    }

    const asked = [...new Set(parsed.data.gameCodes)];
    // 平台侧带 includeHidden:与游戏库列表同一口径(停用的游戏在列表里、能勾选,
    // 这里不带的话会被当成「目录里没有的」跳过 —— 与 category/bulk 同一处修,2026-08-29)。
    // 租户侧维持 listTenantGames:租户列表本来就不含停用/退市的行,勾不到就不存在这个不一致。
    const catalog = isPlatform ? await catalogMeta(undefined, { includeHidden: true }) : await listTenantGames(tenantId!);
    const known = new Map(catalog.map((g) => [g.code, g.categoryId]));
    const codes = asked.filter((c) => known.has(c));
    if (codes.length === 0) return jsonError('这些游戏码都不在目录里', 404);

    // ④ **二级只能收它自己那个一级下的游戏**(2026-08-29 加)。
    //    界面上的级联选择框已经保证了这一点,但只有界面保证 = 没有保证:
    //    「只选二级不选一级」那条路(租户侧下拉、两侧的单独指派)绕过了级联,
    //    直接调接口更是绕过了整个前端。放进来的后果不是显示难看 ——
    //    `gamePlaneKeys` 会按这个二级的档给这款游戏计费,而它人在另一个厅里。
    const wrongParent = subCategoryId
      ? codes.filter((c) => known.get(c) !== parentCategoryId)
      : [];
    const targets = codes.filter((c) => !wrongParent.includes(c));
    if (targets.length === 0) {
      return jsonError('这些游戏都不在该二级分类所属的一级分类下 —— 请先把它们归到那个一级分类', 400);
    }

    // 先数「本来属于别的自建二级」的,再写 —— 写完就数不出来了。
    const prior = await prisma.gameSubCategoryMember.findMany({
      where: { tenantId, gameCode: { in: targets } },
      select: { gameCode: true, subCategoryId: true },
    });
    const moved = prior.filter((p) => p.subCategoryId !== subCategoryId).length;

    await prisma.$transaction([
      prisma.gameSubCategoryMember.deleteMany({ where: { tenantId, gameCode: { in: targets } } }),
      ...(subCategoryId
        ? [prisma.gameSubCategoryMember.createMany({
            data: targets.map((gameCode) => ({ tenantId, gameCode, subCategoryId })),
          })]
        : []),
    ]);

    await writeAudit({
      tenantId, actorLabel: operator.email,
      action: subCategoryId ? 'game.subcategory_assign' : 'game.subcategory_unassign',
      targetType: 'game_subcategory', targetId: subCategoryId ?? '(移出)',
      metadata: { asked: asked.length, matched: targets.length, moved, wrongParent: wrongParent.length },
    });
    return jsonOk({
      asked: asked.length, matched: targets.length, moved, unknown: asked.length - codes.length,
      // 「跳过了几款、为什么」要回给运营 —— 只回 matched 的话,勾了 20 款只进去 3 款
      // 会被读成接口出错。
      wrongParent: wrongParent.length,
    });
  } catch (e) {
    return handleError(e);
  }
}
