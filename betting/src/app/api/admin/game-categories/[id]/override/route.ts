import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { hasPermission } from '@/lib/adminSession';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 租户对**平台分类**的本站表现覆盖:显示名 / 排序 / 隐藏。
//
// 与 `../route.ts`(改分类本体)的分工:
//   - 平台改本体 = 改原名,**所有租户一起变**;
//   - 租户改覆盖 = 只改本站,别的租户看到的还是原名。
// 所以这条路由**只对租户开放**;平台走本体那条,不许两个入口写同一个名字。
//
// 隔离:`tenantId` 只从 `adminScope()` 取。请求体里没有也不接受 tenantId ——
// 接受的话租户 A 就能改租户 B 的站点显示。

async function tenantScoped(id: string) {
  const { operator, isPlatform } = await adminScope();
  // 平台侧没有"覆盖"这回事:它改的就是原名(handleError 会把这句话原样回给界面)
  if (isPlatform) throw new Error('平台侧请直接修改分类名,覆盖仅供租户使用');
  if (!hasPermission(operator, 'games.manage')) throw new Error('FORBIDDEN');
  const tenantId = operator.tenantId!;
  // 名字 / 排序 / 整站隐藏三项**只有平台分类**能被覆盖;租户自己的私有分类直接改本体(否则同一个名字两个写入点)。
  // 但「首页隐藏」(`homeHidden`)平台分类与自建分类都能设 —— 它是本站的展示决定、自建分类没有别处可存,
  // 也不存在两个写入点,所以这里两种分类都查出来,由 PUT 按字段分别放行。
  const category = await prisma.gameCategory.findFirst({ where: { id, OR: [{ tenantId: null }, { tenantId }] } });
  return { operator, tenantId, category };
}

const updateSchema = z.object({
  label: z.string().max(20).nullable().optional(),
  sortOrder: z.number().int().min(0).max(10000).nullable().optional(),
  hidden: z.boolean().optional(),
  /** 只管首页:true = 首页楼层不列这个厅,顶栏 / 游戏厅 / 下注都照常(**不是**上面那个整站隐藏)。 */
  homeHidden: z.boolean().optional(),
});

export async function PUT(req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator, tenantId, category } = await tenantScoped(params.id);
    if (!category) return jsonError('分类不存在或不可覆盖', 404);
    const parsed = updateSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const { label, sortOrder, hidden, homeHidden } = parsed.data;
    if (label === undefined && sortOrder === undefined && hidden === undefined && homeHidden === undefined) {
      return jsonError('没有要修改的项');
    }
    // 自建分类只放行 `homeHidden`:名字 / 排序请直接改分类本体,整站隐藏对自建分类没有意义(想撤就删或下架)。
    if (category.tenantId !== null && (label !== undefined || sortOrder !== undefined || hidden !== undefined)) {
      return jsonError('自建分类的名称与排序请直接修改分类本身;这里只能设置「首页显示」', 400);
    }

    // 空白串按"不覆盖"存 null —— 存成空串的话玩家端会看到一个没有名字的厅
    const cleanLabel = label === undefined ? undefined : (label && label.trim() !== '' ? label.trim() : null);

    await prisma.tenantCategoryOverride.upsert({
      where: { tenantId_categoryId: { tenantId, categoryId: category.id } },
      create: {
        tenantId,
        categoryId: category.id,
        label: cleanLabel ?? null,
        sortOrder: sortOrder ?? null,
        hidden: hidden ?? false,
        homeHidden: homeHidden ?? false,
      },
      update: {
        ...(cleanLabel !== undefined ? { label: cleanLabel } : {}),
        ...(sortOrder !== undefined ? { sortOrder } : {}),
        ...(hidden !== undefined ? { hidden } : {}),
        ...(homeHidden !== undefined ? { homeHidden } : {}),
      },
    });

    await writeAudit({
      tenantId, actorLabel: operator.email,
      action: homeHidden !== undefined && label === undefined && sortOrder === undefined && hidden === undefined
        ? 'game_category.home_visibility' : 'game_category.override',
      targetType: 'game_category', targetId: category.id,
      ...(homeHidden !== undefined ? { metadata: { homeHidden } } : {}),
    });
    return jsonOk({ id: category.id });
  } catch (e) {
    return handleError(e);
  }
}

// 清空覆盖 = 名称、排序、隐藏三项(连同「首页显示」)一起回退平台默认。
export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator, tenantId, category } = await tenantScoped(params.id);
    if (!category) return jsonError('分类不存在或不可覆盖', 404);
    await prisma.tenantCategoryOverride.deleteMany({ where: { tenantId, categoryId: category.id } });
    await writeAudit({
      tenantId, actorLabel: operator.email,
      action: 'game_category.override_clear', targetType: 'game_category', targetId: category.id,
    });
    return jsonOk({ id: category.id });
  } catch (e) {
    return handleError(e);
  }
}
