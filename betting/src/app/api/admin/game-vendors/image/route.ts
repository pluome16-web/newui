import { adminScope } from '@/lib/adminScope';
import { prisma } from '@/lib/prisma';
import { writeAudit } from '@/lib/audit';
import { catalogMeta } from '@/lib/games';
import { loadCategoryMaps } from '@/lib/gameCategories';
import { saveUploadedGameImage } from '@/lib/gameImage';
import { VENDOR_IMG_MAX_KB } from '@/lib/vendorImageSpec';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 厂商横幅图(首页楼层的厂商卡用)的上传与清除 —— **只有租户后台能传**(`games.manage`,`tenantOnly`)。
// 勘误(2026-09-20 PO 定):原来同一个路由还服务平台角色(`tenants.manage` → 全租户跟随的「平台默认图」,
// 存在 `GameVendorOverride.heroImageId`)。PO 明确「平台后台不需要支持上传厂商图,租户上传即可」,
// 于是平台一档整个删除(字段、上传口、玩家端解析链里那一档都没了),平台角色调用会被 `tenantOnly` 挡下。
// 玩家端只有两种画法:租户自传的图(`TenantVendorImage`),或站点内置封面(`providers.ts` 的 `art`),在 `mergeVendorDefs` 里算。
// 只管**图**:名字 / 排序 / 隐藏仍是平台级(`../route.ts` 的 PUT 只有平台能调),租户在这里改不了。
//
// **按分类各传各的**(PO 2026-09-20 定):请求带 `categoryId`(query),同一家厂商在不同分类下的图互不相干 ——
// 之前按厂商全局存,在一个分类传图会让其它分类的同一厂商跟着变。`categoryId` 必须是本租户看得到的分类(平台分类或自建分类)。
//
// 「清除」= **删掉那一行**(DELETE),回到内置封面,不是存一个空 id。

export const dynamic = 'force-dynamic';

/** 分类 id 必须是本租户的分类映射里有的(平台分类或自建分类):拼错 / 别的租户的私有分类 id 一律拒绝,不建永不生效的行。 */
async function categoryOrNull(tenantId: string, categoryId: string): Promise<boolean> {
  if (!categoryId || categoryId.length > 64) return false;
  return (await loadCategoryMaps(tenantId)).byId.has(categoryId);
}

export async function POST(req: Request) {
  try {
    const { operator } = await adminScope('games.manage', { tenantOnly: true });
    // 表单只解析一次(body 只能读一遍):厂商码走 query,文件走 multipart 的 `file`。
    const vendorKey = new URL(req.url).searchParams.get('vendorKey') ?? '';
    if (!vendorKey || vendorKey.length > 64) return jsonError('缺 vendorKey');
    const categoryId = new URL(req.url).searchParams.get('categoryId') ?? '';
    if (!(await categoryOrNull(operator.tenantId!, categoryId))) return jsonError('缺少或不认识的分类(厂商图按分类各传各的)', 400);
    // 厂商码必须真实存在于目录里(与 `../route.ts` PUT 同一道校验):不校验的话拼错一个码
    // 会建出一行永不生效的图,而页面上看起来配好了。
    const known = new Set((await catalogMeta()).map((g) => g.provider).filter(Boolean) as string[]);
    if (!known.has(vendorKey)) return jsonError('目录里没有这个厂商', 404);

    const imageId = await saveUploadedGameImage(req, { maxKb: VENDOR_IMG_MAX_KB });

    const tenantId = operator.tenantId!;
    const prev = await prisma.tenantVendorImage.findUnique({
      where: { tenantId_categoryId_vendorKey: { tenantId, categoryId, vendorKey } }, select: { imageId: true },
    });
    await prisma.tenantVendorImage.upsert({
      where: { tenantId_categoryId_vendorKey: { tenantId, categoryId, vendorKey } },
      create: { tenantId, categoryId, vendorKey, imageId },
      update: { imageId },
    });
    // 先指向新图、再删旧图:反过来的话中间那一刻玩家端拿到一个已经不存在的 id
    if (prev?.imageId) await prisma.gameImage.delete({ where: { id: prev.imageId } }).catch(() => {});
    await writeAudit({
      tenantId, actorLabel: operator.email,
      action: 'game.vendor_image_set_override', targetType: 'vendor', targetId: vendorKey,
      metadata: { categoryId },
    });
    return jsonOk({ vendorKey, categoryId, imageUrl: `/api/games/image/${imageId}` });
  } catch (e) {
    // `saveUploadedGameImage` 抛 `ImageUploadError`(DomainError,格式 / 体积等人话),`handleError` 原样回给界面
    return handleError(e);
  }
}

/** 清除本站在**这个分类下**自传的厂商图:**删覆盖行**,回到内置封面(别的分类下的同一家厂商不受影响)。 */
export async function DELETE(req: Request) {
  try {
    const { operator } = await adminScope('games.manage', { tenantOnly: true });
    const vendorKey = new URL(req.url).searchParams.get('vendorKey') ?? '';
    if (!vendorKey) return jsonError('缺 vendorKey');
    const categoryId = new URL(req.url).searchParams.get('categoryId') ?? '';
    if (!categoryId || categoryId.length > 64) return jsonError('缺少分类(厂商图按分类各传各的)', 400);

    const tenantId = operator.tenantId!;
    const prev = await prisma.tenantVendorImage.findUnique({
      where: { tenantId_categoryId_vendorKey: { tenantId, categoryId, vendorKey } }, select: { imageId: true },
    });
    if (prev) {
      // 先删行、再删图:图带 onDelete Cascade,反过来会让行被级联带走,而下面的 deleteMany 就成了空操作
      await prisma.tenantVendorImage.deleteMany({ where: { tenantId, categoryId, vendorKey } });
      await prisma.gameImage.delete({ where: { id: prev.imageId } }).catch(() => {});
    }
    await writeAudit({
      tenantId, actorLabel: operator.email,
      action: 'game.vendor_image_clear_override', targetType: 'vendor', targetId: vendorKey,
      metadata: { categoryId },
    });
    return jsonOk({ vendorKey, categoryId });
  } catch (e) {
    return handleError(e);
  }
}
