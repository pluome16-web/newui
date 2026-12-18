import { z } from 'zod';
import type { GameCategory } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { hasPermission } from '@/lib/adminSession';
import { writeAudit } from '@/lib/audit';
import { isBuiltinCategoryKey } from '@/lib/categoryKeySpec';
import { previewDelete, executeDelete, refusalLines, type DeleteSubject } from '@/lib/categoryDelete';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 单个分类:改名/排序 + 删除。所有权收敛:平台只能动平台级(tenantId null),
// 租户只能动自己的私有分类(平台分类对租户只读,内置分类平台可改名但不可删)。
//
// ── 删除走「预演 → 带指纹确认」两步(PRD `2026-09-14-category-delete-venue-cleanup`)──
// GET = 预演:它名下的场馆行、每款游戏会换到哪一行场馆、换前换后的价、拒绝项。
// DELETE 必须带回预演给的 `digest`,在事务里锁内重算、比指纹、执行(`lib/categoryDelete.ts`)。
// **没有指纹的 DELETE 一律拒绝** —— 否则绕过弹窗直接调接口,就是删了分类却没人看过换价清单。

export const dynamic = 'force-dynamic';

async function ownScoped(id: string) {
  const { operator, isPlatform } = await adminScope();
  if (!hasPermission(operator, isPlatform ? 'tenants.manage' : 'games.manage')) throw new Error('FORBIDDEN');
  const category = await prisma.gameCategory.findFirst({
    where: { id, tenantId: isPlatform ? null : operator.tenantId! },
  });
  return { operator, isPlatform, category };
}

const subjectOf = (c: GameCategory): DeleteSubject =>
  ({ kind: 'category', id: c.id, key: c.key, label: c.label, tenantId: c.tenantId });

/** 平台分类被指派中 → Restrict 会拦,提前给人话。租户分类被自己的游戏引用 → SetNull 回落,允许。 */
async function assignedCount(categoryId: string): Promise<number> {
  return prisma.gameCatalogCategory.count({ where: { categoryId } });
}

const updateSchema = z.object({
  label: z.string().min(1).max(20).optional(),
  sortOrder: z.number().int().min(0).max(10000).optional(),
});

export async function PUT(req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator, isPlatform, category } = await ownScoped(params.id);
    if (!category) return jsonError('分类不存在', 404);
    const parsed = updateSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');

    await prisma.gameCategory.update({
      where: { id: category.id },
      data: {
        ...(parsed.data.label !== undefined ? { label: parsed.data.label } : {}),
        ...(parsed.data.sortOrder !== undefined ? { sortOrder: parsed.data.sortOrder } : {}),
      },
    });
    await writeAudit({ tenantId: isPlatform ? null : operator.tenantId, actorLabel: operator.email, action: 'game_category.update', targetType: 'game_category', targetId: category.id });
    return jsonOk({ id: category.id });
  } catch (e) {
    return handleError(e);
  }
}

/** 删除预演(只读)。 */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  try {
    const { category } = await ownScoped(params.id);
    if (!category) return jsonError('分类不存在', 404);
    if (isBuiltinCategoryKey(category.key)) return jsonError('内置分类不可删除(可改名/排序)', 400);
    const assigned = await assignedCount(category.id);
    if (assigned > 0) return jsonError(`该分类还被 ${assigned} 款游戏指派中,请先改派再删除`, 400);
    const preview = await previewDelete(subjectOf(category));
    return jsonOk({ ...preview, refusalLines: refusalLines(preview.tenants, category.tenantId === null) });
  } catch (e) {
    return handleError(e);
  }
}

export async function DELETE(req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator, isPlatform, category } = await ownScoped(params.id);
    if (!category) return jsonError('分类不存在', 404);
    // **不许写回 `if (category.key)`**(2026-09-07 战役 T02 改)。自建分类从这一批起
    // 也有稳定标识,按「有没有 key」判的话每一个自建分类都变成不可删,
    // 而且拒绝文案会睁眼说瞎话(「内置分类不可删除」)。判据单源见 `categoryKeySpec.ts`。
    if (isBuiltinCategoryKey(category.key)) return jsonError('内置分类不可删除(可改名/排序)', 400);

    const assigned = await assignedCount(category.id);
    if (assigned > 0) return jsonError(`该分类还被 ${assigned} 款游戏指派中,请先改派再删除`, 400);

    const digest = new URL(req.url).searchParams.get('digest') ?? '';
    if (!digest) return jsonError('请先打开删除确认,看过受影响的场馆与价格清单再删', 400);

    const result = await executeDelete(subjectOf(category), digest);
    await writeAudit({
      tenantId: isPlatform ? null : operator.tenantId, actorLabel: operator.email,
      action: 'game_category.delete', targetType: 'game_category', targetId: category.id,
      metadata: { key: category.key, label: category.label, ...result },
    });
    return jsonOk({ id: category.id, ...result });
  } catch (e) {
    return handleError(e);
  }
}
