import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { hasPermission } from '@/lib/adminSession';
import { writeAudit } from '@/lib/audit';
import { ensureBuiltinCategories } from '@/lib/gameCategories';
import { applyCategoryOverrides } from '@/lib/categoryOverrides';
import { isBuiltinCategoryKey, tenantCategoryKey } from '@/lib/categoryKeySpec';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 游戏分类管理:平台(tenants.manage)管平台级分类;租户(games.manage)管自己的私有分类,
// 同时能看到平台分类(只读)。内置分类行由 ensureBuiltinCategories 惰性建好。

function requiredPerm(isPlatform: boolean): string {
  return isPlatform ? 'tenants.manage' : 'games.manage';
}

export async function GET() {
  try {
    const { operator, isPlatform } = await adminScope();
    if (!hasPermission(operator, requiredPerm(isPlatform))) return jsonError('无权限', 403);
    await ensureBuiltinCategories();
    const [categories, overrides] = await Promise.all([
      prisma.gameCategory.findMany({
        where: isPlatform ? { tenantId: null } : { OR: [{ tenantId: null }, { tenantId: operator.tenantId! }] },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      }),
      isPlatform
        ? Promise.resolve([])
        : prisma.tenantCategoryOverride.findMany({
            where: { tenantId: operator.tenantId! },
            select: { categoryId: true, label: true, sortOrder: true, hidden: true, homeHidden: true },
          }),
    ]);
    const ovByCat = new Map(overrides.map((o) => [o.categoryId, o]));
    const baseLabels = new Map(categories.map((c) => [c.id, c.label]));
    // 复用玩家端那份合并口径 —— 后台列表的顺序/名字必须与玩家看到的一致。
    // 各写一遍的形态是「后台按一个顺序排、玩家端按另一个顺序显示」,而两处代码单看都对。
    const { categories: merged } = applyCategoryOverrides(categories, overrides);
    return jsonOk({
      categories: merged.map((c) => {
        const ov = c.tenantId === null ? ovByCat.get(c.id) : undefined;
        return {
          id: c.id,
          // label = 本站实际显示的名字;baseLabel = 平台原名(仅当被覆盖时才与 label 不同)。
          // 两个都给,界面才能说清「本站显示为 X(平台原名:Y)」—— 只给一个的话,
          // 运营改完看到的是自己的名字,却不知道平台那边叫什么、也不知道自己覆盖过。
          label: c.label,
          baseLabel: baseLabels.get(c.id) ?? c.label,
          sortOrder: c.sortOrder,
          hidden: ov?.hidden ?? false,
          overridden: !!ov && (ov.label !== null || ov.sortOrder !== null || ov.hidden || ov.homeHidden),
          // **首页隐藏**(2026-09-20):与上面的 `hidden`(整站隐藏)是两件事,前端两个开关不放同一行。
          // 平台分类与租户自建分类都读这一位(自建分类没有别处可存);平台视角没有覆盖行,恒 false。
          homeHidden: ovByCat.get(c.id)?.homeHidden ?? false,
          // **不许写成 `!!c.key`**(2026-09-07 战役 T02 改)。自建分类从这一批起也有
          // 稳定标识(根因修,见 `categoryKeySpec.ts`),按「有没有 key」判的话每一个
          // 自建分类都会显示成「内置」、删除按钮跟着消失 —— 能力凭空没了而全绿。
          builtin: isBuiltinCategoryKey(c.key),
          own: isPlatform ? c.tenantId === null : c.tenantId === operator.tenantId,
        };
      }),
    });
  } catch (e) {
    return handleError(e);
  }
}

const createSchema = z.object({
  label: z.string().trim().min(1, '请输入新分类名').max(20),
  sortOrder: z.number().int().min(0).max(10000).optional(),
});

export async function POST(req: Request) {
  try {
    const { operator, isPlatform } = await adminScope();
    if (!hasPermission(operator, requiredPerm(isPlatform))) return jsonError('无权限', 403);
    const parsed = createSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0].message);

    const tenantId = isPlatform ? null : operator.tenantId!;
    const last = await prisma.gameCategory.findFirst({
      where: { tenantId }, orderBy: { sortOrder: 'desc' }, select: { sortOrder: true },
    });
    // 建行 → 立刻补上稳定标识(战役 T02 根因修,裁决 D-21)。标识由 id 算出来,
    // 所以只能建完再写;两步放进一个事务,免得中途失败留下一个没有标识的分类 ——
    // 那种行的表现是它下面的游戏在场馆模型里永远未归属(不返水 + 打码 0%),而且静默。
    // ⚠️ 标识**不进 `createSchema`**:它是系统生成的,不许由请求体决定
    //    (`key` 是全局唯一列,放开等于让一个租户占掉别人的键)。
    const category = await prisma.$transaction(async (tx) => {
      const row = await tx.gameCategory.create({
        data: { tenantId, label: parsed.data.label, sortOrder: parsed.data.sortOrder ?? (last?.sortOrder ?? 40) + 10 },
      });
      return tx.gameCategory.update({ where: { id: row.id }, data: { key: tenantCategoryKey(row.id) } });
    });
    await writeAudit({ tenantId, actorLabel: operator.email, action: 'game_category.create', targetType: 'game_category', targetId: category.id });
    return jsonOk({ id: category.id });
  } catch (e) {
    return handleError(e);
  }
}
