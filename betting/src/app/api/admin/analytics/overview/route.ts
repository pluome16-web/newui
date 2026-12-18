import { adminScope } from '@/lib/adminScope';
import { tenantById } from '@/lib/tenant';
import { tenantTzOffsetMin } from '@/lib/tenant';
import { overview } from '@/lib/analyticsQuery';
import { checkWindow, DEFAULT_WINDOW_DAYS } from '@/lib/analyticsSpec';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 行为概览(聚合)。平台可看,但**必须指定一个租户** —— 曲线要按租户时区画,
// 混着看的话"每日活跃"这条线是跨时区拼起来的,交界处会有说不清的凸起(口径②)。

export async function GET(req: Request) {
  try {
    const { operator, isPlatform } = await adminScope('analytics.view');
    const params = new URL(req.url).searchParams;

    const w = checkWindow(Number(params.get('days') ?? DEFAULT_WINDOW_DAYS));
    if (!w.ok) return jsonError(w.reason);

    const tenantId = isPlatform ? params.get('tenantId') : operator.tenantId;
    if (!tenantId) return jsonError('平台侧请先选择一个租户(曲线按该租户时区计算)');
    const tenant = await tenantById(tenantId);
    if (!tenant) return jsonError('租户不存在', 404);

    const result = await overview(tenant.id, w.days, tenantTzOffsetMin(tenant));
    return jsonOk({ days: w.days, tenant: { id: tenant.id, name: tenant.name }, result });
  } catch (e) {
    return handleError(e);
  }
}
