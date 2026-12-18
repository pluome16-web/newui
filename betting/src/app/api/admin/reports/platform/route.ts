import { adminScope } from '@/lib/adminScope';
import { platformBridge, monthlySettlement, qualityCompare, gameRtpAnomaly, concentrationTrend, fundFlowCompare, riskExposure, growthCurve, marketDistribution } from '@/lib/platformReports';
import { jsonOk, jsonError, handleError } from '@/lib/api';

export const dynamic = 'force-dynamic';

// 平台侧跨租户经营分析(只读,账本口径)。跨租户 = 平台专属(tenants.manage + isPlatform)。
// view: bridge 平台毛利桥·按租户下钻 · monthly 月度可结算 GGR。
export async function GET(req: Request) {
  try {
    const { isPlatform } = await adminScope('tenants.manage');
    if (!isPlatform) return jsonError('仅平台后台可用', 403);
    const { searchParams } = new URL(req.url);
    const view = searchParams.get('view') ?? 'bridge';
    const range = Math.min(365, Math.max(1, Number(searchParams.get('range')) || 30));
    const months = Math.min(24, Math.max(1, Number(searchParams.get('months')) || 6));

    switch (view) {
      case 'bridge': return jsonOk(await platformBridge(range));
      case 'monthly': return jsonOk(await monthlySettlement(months));
      case 'quality': return jsonOk(await qualityCompare(range));
      case 'rtp': return jsonOk(await gameRtpAnomaly(range));
      case 'concentration': return jsonOk(await concentrationTrend(Number(searchParams.get('weeks')) || 12));
      case 'fundflow': return jsonOk(await fundFlowCompare(range));
      case 'exposure': return jsonOk(await riskExposure(range));
      case 'growth': return jsonOk(await growthCurve(Number(searchParams.get('weeks')) || 12));
      case 'market': return jsonOk(await marketDistribution(searchParams.get('basis') === 'last' ? 'last' : 'signup'));
      default: return jsonError('未知报表视图');
    }
  } catch (e) {
    if (e instanceof Error && e.message === 'FORBIDDEN') return jsonError('无权限', 403);
    return handleError(e);
  }
}
