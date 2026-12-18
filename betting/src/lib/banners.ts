import 'server-only';
import { z } from 'zod';
import { prisma } from './prisma';

// 首页大厅 Banner(纯租户自配;租户无任何启用条目时玩家端**整块不渲染**,
// 内置默认帧已于 2026-08-06 删除)。
// 纯图片 Banner:亮色图必填、暗色图选填(缺省昼夜都用亮色图),外加可选整图跳转链接。
// 图片走 GameImage 通用存储,Banner 大图上限 5MB(建议按 `bannerSpec` 的尺寸做图)。
// 勘误(2026-09-20 PO 定):原写「放宽到 1MB」,现放宽到 5MB —— 高清大图(2560 宽)1MB 压不下来。上限只此一处,
// 两个接口(新建 / 修改)与后台提示文案都读它;**放宽的代价**是首页 Banner 图变大、手机首屏更慢,运营自己权衡。

export const BANNER_MAX_KB = 5 * 1024;

const fieldsSchema = z.object({
  ctaHref: z.string().max(300).optional(),
  enabled: z.boolean().optional(),
});

// 解析 multipart 表单里的 Banner 文本字段(文件字段由调用方单独处理)。
export function parseBannerForm(form: FormData) {
  const bool = (v: FormDataEntryValue | null) => v === '1' || v === 'true';
  const str = (k: string) => {
    const v = form.get(k);
    return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
  };
  return fieldsSchema.safeParse({
    ctaHref: str('ctaHref'),
    enabled: form.has('enabled') ? bool(form.get('enabled')) : undefined,
  });
}

// 玩家端:当前租户启用中的 Banner(按排序)。
export async function getEnabledBanners(tenantId: string) {
  return prisma.banner.findMany({
    where: { tenantId, enabled: true },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
  });
}
