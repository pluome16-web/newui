import { adminScope } from '@/lib/adminScope';
import { prisma } from '@/lib/prisma';
import { coverageGapView } from '@/lib/providerRoundGap';
import { providerGapNote, vendorGapVerdict } from '@/lib/providerRoundGapSpec';
import { settlementSignalOf } from '@/lib/providerCapabilities';
import { providerLabel } from '@/app/games/providers';
import { jsonOk, handleError } from '@/lib/api';

/**
 * 「覆盖缺口度量」取数(PRD §3.4 + D-5)。**只读**,不补计提、不改任何判据。
 *
 * 与服务状况页主接口分开,是因为它比那边贵得多:主接口挂在 15 秒轮询上,
 * 这一条只在打开页面与手动刷新时取(服务端另有 60 秒缓存)。
 *
 * 权限沿用服务状况页的 `dashboard.view`(PRD §4:**不新开权限键**)。
 * 租户作用域从会话推:平台看全部租户的合计,租户只看自己 —— 不看请求里传了什么。
 *
 * 供应商展示名在**这一层**贴。`src/lib` 不许引厂商展示名模块(与 `api/admin/services` 同一做法)。
 */
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const { operator, isPlatform } = await adminScope('dashboard.view');
    const tenantIds = isPlatform
      ? (await prisma.tenant.findMany({ select: { id: true } })).map((t) => t.id)
      : [operator.tenantId!];
    const view = await coverageGapView(tenantIds);
    return jsonOk({
      ...view,
      scope: isPlatform ? 'platform' : 'tenant',
      vendors: view.vendors.map((v) => ({
        ...v, name: v.vendor ? `${providerLabel(v.provider)} · ${v.vendor}` : providerLabel(v.provider),
        note: providerGapNote(v.provider),
        ...vendorGapVerdict(v.provider, v.vendor, v.stillGap, settlementSignalOf(v.provider, v.vendor)),
      })),
    });
  } catch (e) {
    return handleError(e);
  }
}
