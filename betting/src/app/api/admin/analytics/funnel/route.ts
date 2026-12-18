import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { tenantById } from '@/lib/tenant';
import { funnel, funnelByTenant } from '@/lib/analyticsQuery';
import { checkWindow, DEFAULT_WINDOW_DAYS } from '@/lib/analyticsSpec';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 转化漏斗。**平台可看**(聚合),但按口径⑬是**分租户对比**而不是把所有人混算 ——
// 混算会把不同租户的转化率平均掉,得出一个谁也用不上的数。

/** 平台侧一次最多对比多少个租户(再多一屏也看不完,而每个租户是一轮查询)。 */
const MAX_TENANTS = 20;

export async function GET(req: Request) {
  try {
    const { operator, isPlatform } = await adminScope('analytics.view');
    const params = new URL(req.url).searchParams;

    // **后端再校验一次时间窗** —— 前端下拉只给 7/30/90,但接口是公开的,
    // 直接传 365 就绕过去了(前端限制不是限制)。
    const w = checkWindow(Number(params.get('days') ?? DEFAULT_WINDOW_DAYS));
    if (!w.ok) return jsonError(w.reason);

    if (!isPlatform) {
      const result = await funnel(operator.tenantId!, w.days);
      return jsonOk({ scope: 'tenant', days: w.days, result });
    }

    // 平台侧:指定租户则看那一个,否则按租户分行对比
    const only = params.get('tenantId');
    if (only) {
      const t = await tenantById(only);
      if (!t) return jsonError('租户不存在', 404);
      return jsonOk({ scope: 'tenant', days: w.days, tenant: { id: t.id, name: t.name }, result: await funnel(t.id, w.days) });
    }
    const tenants = await prisma.tenant.findMany({
      where: { status: 'ACTIVE' }, select: { id: true, name: true }, orderBy: { createdAt: 'asc' }, take: MAX_TENANTS,
    });
    const rows = await funnelByTenant(tenants.map((t) => t.id), w.days);
    return jsonOk({
      scope: 'platform', days: w.days,
      rows: rows.map((r) => ({ ...r, name: tenants.find((t) => t.id === r.tenantId)?.name ?? r.tenantId })),
    });
  } catch (e) {
    return handleError(e);
  }
}
