import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { writeAudit } from '@/lib/audit';
import { saveImageFile } from '@/lib/gameImage';
import { parseBannerForm, BANNER_MAX_KB } from '@/lib/banners';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 首页大厅 Banner 管理(纯租户自配;marketing.manage)。
// 纯图片,按「屏幕 × 昼夜」四张图槽:桌面亮(必填)/桌面暗/移动亮/移动暗。

const imgUrl = (id: string | null) => (id ? `/api/games/image/${id}` : null);

async function save(form: FormData, key: string): Promise<string | null> {
  return form.get(key) instanceof File ? saveImageFile(form.get(key), BANNER_MAX_KB * 1024) : null;
}

export async function GET() {
  try {
    const { operator } = await adminScope('marketing.manage', { tenantOnly: true });
    const banners = await prisma.banner.findMany({
      where: { tenantId: operator.tenantId! },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    return jsonOk({
      banners: banners.map((b) => ({
        id: b.id,
        ctaHref: b.ctaHref,
        deskLightUrl: imgUrl(b.imageDeskLightId),
        deskDarkUrl: imgUrl(b.imageDeskDarkId),
        mobLightUrl: imgUrl(b.imageMobLightId),
        mobDarkUrl: imgUrl(b.imageMobDarkId),
        sortOrder: b.sortOrder,
        enabled: b.enabled,
      })),
    });
  } catch (e) {
    return handleError(e);
  }
}

export async function POST(req: Request) {
  try {
    const { operator } = await adminScope('marketing.manage', { tenantOnly: true });
    const tenantId = operator.tenantId!;
    const form = await req.formData();
    const parsed = parseBannerForm(form);
    if (!parsed.success) return jsonError(parsed.error.issues[0].message);

    // 桌面亮色图必填,其余选填。
    if (!(form.get('fileDeskLight') instanceof File)) return jsonError('请上传桌面·亮色 Banner 图');
    const imageDeskLightId = await saveImageFile(form.get('fileDeskLight'), BANNER_MAX_KB * 1024);
    const imageDeskDarkId = await save(form, 'fileDeskDark');
    const imageMobLightId = await save(form, 'fileMobLight');
    const imageMobDarkId = await save(form, 'fileMobDark');

    // 追加到末尾:取当前最大 sortOrder + 1。
    const last = await prisma.banner.findFirst({ where: { tenantId }, orderBy: { sortOrder: 'desc' }, select: { sortOrder: true } });
    const banner = await prisma.banner.create({
      data: {
        tenantId,
        ctaHref: parsed.data.ctaHref ?? null,
        enabled: parsed.data.enabled ?? true,
        imageDeskLightId,
        imageDeskDarkId,
        imageMobLightId,
        imageMobDarkId,
        sortOrder: (last?.sortOrder ?? -1) + 1,
      },
    });
    await writeAudit({ tenantId, actorLabel: operator.email, action: 'banner.create', targetType: 'banner', targetId: banner.id });
    return jsonOk({ id: banner.id });
  } catch (e) {
    return handleError(e);
  }
}
