import { adminScope } from '@/lib/adminScope';
import { hasPermission } from '@/lib/adminSession';
import { prisma } from '@/lib/prisma';
import { writeAudit } from '@/lib/audit';
import { isKnownGameCode, ensureTenantGames } from '@/lib/games';
import { saveUploadedGameImage } from '@/lib/gameImage';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 一个路由服务两种角色(与 /admin/games 页面本身的双视图设计一致):
//   平台(tenants.manage) → 设置该游戏的「平台默认图」(GameCatalogImage,全租户生效)
//   租户(games.manage)   → 设置自己看到的该游戏「覆盖图」(TenantGame.imageId,仅本租户)
// 三层回退(租户覆盖 → 平台默认 → 渐变+emoji)在 src/lib/games.ts 解析,这里只负责写入。

export async function POST(req: Request, { params }: { params: { code: string } }) {
  try {
    const { operator, isPlatform } = await adminScope();
    if (!hasPermission(operator, isPlatform ? 'tenants.manage' : 'games.manage')) {
      return jsonError('无权限', 403);
    }
    const gameCode = decodeURIComponent(params.code);
    if (!(await isKnownGameCode(gameCode))) return jsonError('未知游戏', 404);

    const imageId = await saveUploadedGameImage(req);

    if (isPlatform) {
      const prev = await prisma.gameCatalogImage.findUnique({ where: { gameCode } });
      await prisma.gameCatalogImage.upsert({
        where: { gameCode },
        create: { gameCode, imageId },
        update: { imageId },
      });
      if (prev) await prisma.gameImage.delete({ where: { id: prev.imageId } }).catch(() => {});
      await writeAudit({ tenantId: null, actorLabel: operator.email, action: 'game.image_set_default', targetType: 'game', targetId: gameCode });
    } else {
      const tenantId = operator.tenantId!;
      await ensureTenantGames(tenantId);
      const prev = await prisma.tenantGame.findUnique({ where: { tenantId_gameCode: { tenantId, gameCode } } });
      await prisma.tenantGame.update({ where: { tenantId_gameCode: { tenantId, gameCode } }, data: { imageId } });
      if (prev?.imageId) await prisma.gameImage.delete({ where: { id: prev.imageId } }).catch(() => {});
      await writeAudit({ tenantId, actorLabel: operator.email, action: 'game.image_set_override', targetType: 'game', targetId: gameCode });
    }
    return jsonOk({ gameCode, imageUrl: `/api/games/image/${imageId}` });
  } catch (e) {
    return handleError(e);
  }
}

// 清除:平台清默认图(回退到渐变+emoji);租户清覆盖图(回退到平台默认,再没有则渐变+emoji)。
export async function DELETE(_req: Request, { params }: { params: { code: string } }) {
  try {
    const { operator, isPlatform } = await adminScope();
    if (!hasPermission(operator, isPlatform ? 'tenants.manage' : 'games.manage')) {
      return jsonError('无权限', 403);
    }
    const gameCode = decodeURIComponent(params.code);

    if (isPlatform) {
      const prev = await prisma.gameCatalogImage.findUnique({ where: { gameCode } });
      if (prev) {
        await prisma.gameCatalogImage.delete({ where: { gameCode } });
        await prisma.gameImage.delete({ where: { id: prev.imageId } }).catch(() => {});
      }
      await writeAudit({ tenantId: null, actorLabel: operator.email, action: 'game.image_clear_default', targetType: 'game', targetId: gameCode });
    } else {
      const tenantId = operator.tenantId!;
      const prev = await prisma.tenantGame.findUnique({ where: { tenantId_gameCode: { tenantId, gameCode } } });
      if (prev?.imageId) {
        await prisma.tenantGame.update({ where: { tenantId_gameCode: { tenantId, gameCode } }, data: { imageId: null } });
        await prisma.gameImage.delete({ where: { id: prev.imageId } }).catch(() => {});
      }
      await writeAudit({ tenantId, actorLabel: operator.email, action: 'game.image_clear_override', targetType: 'game', targetId: gameCode });
    }
    return jsonOk({ gameCode });
  } catch (e) {
    return handleError(e);
  }
}
