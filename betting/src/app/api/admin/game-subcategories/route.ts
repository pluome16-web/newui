import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { hasPermission } from '@/lib/adminSession';
import { writeAudit } from '@/lib/audit';
import { catalogMeta, listTenantGames } from '@/lib/games';
import { loadSubCategories } from '@/lib/gameVendors';
import { previewDelete, executeDelete, refusalLines, type DeleteSubject } from '@/lib/categoryDelete';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 自建二级分类的增删改 + 成员指派(2026-08-28 用户拍板)。
//
// ── 两侧都能建,隔离规则与一级分类完全一致 ──────────────────────────────────
//   平台建的(tenantId=null)全租户可见;租户建的只影响自己,平台与别家看不到。
//   **租户不许改平台建的那些**(用户 2026-08-28 拍板「只影响自己」)。
//
// ⚠️ 成员唯一约束是 `(tenantId, gameCode)`:同一侧、一款游戏只属于一个自建二级。
//    指派到新的会**顶掉旧的**,不是叠加 —— 叠加的话费率解析只会取到其中一个,取到哪个看运气。
//
// ── 删除走「预演 → 带指纹确认」(PRD `2026-09-14-category-delete-venue-cleanup` §3.6)──
// 二级被删时,指向它的 `subcat` 场馆行与按行记的配置键**随二级一起删**(推翻旧 PRD 审查 #8)。
// 平台删平台级二级 → 所有租户里指向它的行都要处理(租户可以给平台级二级建场馆行)。
// `GET ?deletePreview=<id>` = 预演;`DELETE ?id=&digest=` 在事务里锁内重算、比指纹、执行。

export const dynamic = 'force-dynamic';

/** 该操作员这一侧的 scope:平台 = null,租户 = 自己的 id。 */
async function scopeOf() {
  const { operator, isPlatform } = await adminScope();
  const perm = isPlatform ? 'tenants.manage' : 'games.manage';
  if (!hasPermission(operator, perm)) throw new Error('FORBIDDEN');
  return { operator, isPlatform, tenantId: isPlatform ? null : operator.tenantId! };
}

/** **只能删本侧建的**:租户拿到平台建的 id 也删不动(与一级分类同规则)。 */
async function ownSub(id: string, tenantId: string | null): Promise<DeleteSubject | null> {
  const row = await prisma.gameSubCategory.findUnique({ where: { id }, select: { id: true, tenantId: true, label: true } });
  if (!row || row.tenantId !== tenantId) return null;
  return { kind: 'subcategory', id: row.id, label: row.label, tenantId: row.tenantId };
}

export async function GET(req: Request) {
  try {
    const { isPlatform, operator, tenantId } = await scopeOf();
    const previewId = new URL(req.url).searchParams.get('deletePreview');
    if (previewId) {
      const subject = await ownSub(previewId, tenantId);
      if (!subject) return jsonError('二级分类不存在,或不由你维护', 404);
      const preview = await previewDelete(subject);
      return jsonOk({ ...preview, refusalLines: refusalLines(preview.tenants, subject.tenantId === null) });
    }
    const list = await loadSubCategories(isPlatform ? null : operator.tenantId!);
    return jsonOk({ subCategories: list });
  } catch (e) {
    return handleError(e);
  }
}

const createSchema = z.object({
  parentCategoryId: z.string().min(1),
  label: z.string().trim().min(1).max(30),
  sortOrder: z.number().int().min(0).max(9999).optional(),
});

export async function POST(req: Request) {
  try {
    const { operator, tenantId } = await scopeOf();
    const parsed = createSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const { parentCategoryId, label, sortOrder } = parsed.data;

    // 一级必须存在,且**必须是本侧看得见的那些**:平台只挂平台分类;
    // 租户可挂平台分类或自己的私有分类,但不许挂到别家租户的分类下。
    const parent = await prisma.gameCategory.findUnique({ where: { id: parentCategoryId } });
    if (!parent) return jsonError('一级分类不存在', 404);
    if (parent.tenantId !== null && parent.tenantId !== tenantId) return jsonError('一级分类不存在', 404);
    if (tenantId === null && parent.tenantId !== null) return jsonError('平台只能在平台级分类下建二级', 400);

    const dup = await prisma.gameSubCategory.findFirst({ where: { tenantId, parentCategoryId, label } });
    if (dup) return jsonError('同一分类下已有同名的二级', 409);

    const row = await prisma.gameSubCategory.create({
      data: { parentCategoryId, tenantId, label, sortOrder: sortOrder ?? 0 },
    });
    await writeAudit({
      tenantId, actorLabel: operator.email, action: 'game.subcategory_create',
      targetType: 'game_subcategory', targetId: row.id, metadata: { label, parentCategoryId },
    });
    return jsonOk({ id: row.id, label: row.label, sortOrder: row.sortOrder, parentCategoryId, tenantId });
  } catch (e) {
    return handleError(e);
  }
}

const patchSchema = z.object({
  id: z.string().min(1),
  label: z.string().trim().min(1).max(30).optional(),
  sortOrder: z.number().int().min(0).max(9999).optional(),
});

export async function PATCH(req: Request) {
  try {
    const { operator, tenantId } = await scopeOf();
    const parsed = patchSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const { id, ...rest } = parsed.data;
    // **只能改本侧建的**:租户拿到平台建的 id 也改不动(与一级分类同规则)。
    const row = await prisma.gameSubCategory.findUnique({ where: { id } });
    if (!row || row.tenantId !== tenantId) return jsonError('二级分类不存在,或不由你维护', 404);
    // 改名撞同名要**说人话**,不能靠唯一约束炸成「服务器错误」(POST 有这道预检,
    // PATCH 原来没有 —— 同一条约束两个入口两种表现,2026-08-29 补齐)。
    if (rest.label) {
      const dup = await prisma.gameSubCategory.findFirst({
        where: { tenantId, parentCategoryId: row.parentCategoryId, label: rest.label, NOT: { id } },
      });
      if (dup) return jsonError('同一分类下已有同名的二级', 409);
    }
    const next = await prisma.gameSubCategory.update({ where: { id }, data: rest });
    await writeAudit({
      tenantId, actorLabel: operator.email, action: 'game.subcategory_update',
      targetType: 'game_subcategory', targetId: id, metadata: rest,
    });
    return jsonOk({ id: next.id, label: next.label, sortOrder: next.sortOrder });
  } catch (e) {
    return handleError(e);
  }
}

export async function DELETE(req: Request) {
  try {
    const { operator, tenantId } = await scopeOf();
    const url = new URL(req.url);
    const id = url.searchParams.get('id') ?? '';
    const subject = await ownSub(id, tenantId);
    if (!subject) return jsonError('二级分类不存在,或不由你维护', 404);
    const digest = url.searchParams.get('digest') ?? '';
    if (!digest) return jsonError('请先打开删除确认,看过受影响的场馆与价格清单再删', 400);
    // 成员随二级删除(schema Cascade);`subcat` 场馆行与配置键在同一事务里一起删,游戏按 `venueOf` 回落。
    const result = await executeDelete(subject, digest);
    await writeAudit({
      tenantId, actorLabel: operator.email, action: 'game.subcategory_delete',
      targetType: 'game_subcategory', targetId: id, metadata: { label: subject.label, ...result },
    });
    return jsonOk({ id, ...result });
  } catch (e) {
    return handleError(e);
  }
}
