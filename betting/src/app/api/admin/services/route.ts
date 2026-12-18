import { adminScope } from '@/lib/adminScope';
import { tenantById } from '@/lib/tenant';
import { platformServiceHealth, tenantServiceHealth, type Service } from '@/lib/serviceHealth';
import { riskHealthOverview } from '@/lib/riskHealth';
import { PROBE_SERVICE_KEY_PREFIX } from '@/lib/providerProbeSpec';
import { providerLabel } from '@/app/games/providers';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// Operational service-health snapshot. Platform operators get platform services +
// a per-tenant matrix; tenant operators get only their own tenant's services.
// Read-only; gated by dashboard.view (any operator). Cross-tenant data only when
// isPlatform (per the isolation rule).
export const dynamic = 'force-dynamic';

/**
 * 游戏方拨测行的人话名在这里贴(2026-09-04 task-08)。`serviceHealth` 只写供应商键 —— `src/lib` 不许引厂商展示名模块
 *(`test/gameHall.test.ts`:分厅只影响怎么逛),与供应商控制台路由 `api/platform/providers` 同一做法。
 */
function withProviderNames(list: Service[]): Service[] {
  return list.map((s) => s.key.startsWith(PROBE_SERVICE_KEY_PREFIX)
    ? { ...s, name: `${providerLabel(s.key.slice(PROBE_SERVICE_KEY_PREFIX.length))} · 游戏方在线拨测` }
    : s);
}

export async function GET() {
  try {
    const { operator, isPlatform } = await adminScope('dashboard.view');
    if (isPlatform) {
      // 风控健康度(T43,决定 8:平台只看各租户的未结数 / 未结高危数 / 超时数,不看案件内容)只在平台视图里。
      // **它取数失败不许拖垮整页**:落 null,页面上显示「取数失败」而不是「没有未结案件」。
      const [view, riskHealth] = await Promise.all([
        platformServiceHealth(),
        riskHealthOverview().catch((e: unknown) => {
          console.warn(`[services] 风控健康度取数失败:${e instanceof Error ? e.message : String(e)}`);
          return null;
        }),
      ]);
      return jsonOk({ scope: 'platform', ...view, platform: withProviderNames(view.platform), riskHealth });
    }
    const tenant = await tenantById(operator.tenantId!);
    if (!tenant) return jsonError('租户不存在', 404);
    const view = await tenantServiceHealth(tenant);
    return jsonOk({ scope: 'tenant', ...view, services: withProviderNames(view.services) });
  } catch (e) {
    return handleError(e);
  }
}
