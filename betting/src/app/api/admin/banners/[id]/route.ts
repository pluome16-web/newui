import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { writeAudit } from '@/lib/audit';
import { saveImageFile } from '@/lib/gameImage';
import { parseBannerForm, BANNER_MAX_KB } from '@/lib/banners';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 单条 Banner:编辑(multipart,可换四张图/删可选图、改链接、启停)+ 删除。
// 所有权按 operator.tenantId 收敛,不信任路径参数——查不到(含他租户的 id)一律 404。

// 可选图槽:上传新图则替换;removeKey=1 则清除;否则保持原值。返回最终 imageId。
async function resolveOptional(
  form: FormData, fileKey: string, removeKey: string, current: string | null,
): Promise<string | null> {
  if (form.get(fileKey) instanceof File) return saveImageFile(form.get(fileKey), BANNER_MAX_KB * 1024);
  if (form.get(removeKey) === '1') return null;
  return current;
}

export async function PUT(req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('marketing.manage', { tenantOnly: true });
    const tenantId = operator.tenantId!;
    const existing = await prisma.banner.findFirst({ where: { id: params.id, tenantId } });
    if (!existing) return jsonError('Banner 不存在', 404);

    const form = await req.formData();
    const parsed = parseBannerForm(form);
    if (!parsed.success) return jsonError(parsed.error.issues[0].message);

    // 桌面亮色图:上传新图则替换(始终必须存在,不可移除)。
    let imageDeskLightId = existing.imageDeskLightId;
    if (form.get('fileDeskLight') instanceof File) {
      imageDeskLightId = await saveImageFile(form.get('fileDeskLight'), BANNER_MAX_KB * 1024);
    }
    if (!imageDeskLightId) return jsonError('请上传桌面·亮色 Banner 图');

    const imageDeskDarkId = await resolveOptional(form, 'fileDeskDark', 'removeDeskDark', existing.imageDeskDarkId);
    const imageMobLightId = await resolveOptional(form, 'fileMobLight', 'removeMobLight', existing.imageMobLightId);
    const imageMobDarkId = await resolveOptional(form, 'fileMobDark', 'removeMobDark', existing.imageMobDarkId);

    await prisma.banner.update({
      where: { id: existing.id },
      data: {
        ctaHref: parsed.data.ctaHref ?? null,
        ...(parsed.data.enabled !== undefined ? { enabled: parsed.data.enabled } : {}),
        imageDeskLightId,
        imageDeskDarkId,
        imageMobLightId,
        imageMobDarkId,
      },
    });
    // 旧图被替换/移除后清理孤儿行(新建行不复用 id,强缓存约定见 games.ts)。
    for (const [oldId, newId] of [
      [existing.imageDeskLightId, imageDeskLightId],
      [existing.imageDeskDarkId, imageDeskDarkId],
      [existing.imageMobLightId, imageMobLightId],
      [existing.imageMobDarkId, imageMobDarkId],
    ] as const) {
      if (oldId && oldId !== newId) {
        await prisma.gameImage.delete({ where: { id: oldId } }).catch(() => {});
      }
    }
    await writeAudit({ tenantId, actorLabel: operator.email, action: 'banner.update', targetType: 'banner', targetId: existing.id });
    return jsonOk({ id: existing.id });
  } catch (e) {
    return handleError(e);
  }
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('marketing.manage', { tenantOnly: true });
    const tenantId = operator.tenantId!;
    const existing = await prisma.banner.findFirst({ where: { id: params.id, tenantId } });
    if (!existing) return jsonError('Banner 不存在', 404);

    await prisma.banner.delete({ where: { id: existing.id } });
    for (const imgId of [existing.imageDeskLightId, existing.imageDeskDarkId, existing.imageMobLightId, existing.imageMobDarkId]) {
      if (imgId) await prisma.gameImage.delete({ where: { id: imgId } }).catch(() => {});
    }
    await writeAudit({ tenantId, actorLabel: operator.email, action: 'banner.delete', targetType: 'banner', targetId: existing.id });
    return jsonOk({ id: existing.id });
  } catch (e) {
    return handleError(e);
  }
}
