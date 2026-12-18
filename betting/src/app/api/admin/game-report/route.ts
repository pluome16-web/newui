import { adminScope } from '@/lib/adminScope';
import { tenantById, tenantTzOffsetMin } from '@/lib/tenant';
import { tenantDayKey } from '@/lib/cashbackPeriods';
import { gameReport } from '@/lib/gameReport';
import { parseGameReportRange } from '@/lib/gameReportSpec';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 「游戏报表」(PRD 2026-10-05-game-report)。只读;日期按站点时区,不传 = 最近 7 天(含今天)。
export async function GET(req: Request) {
  try {
    const { operator } = await adminScope('reports.view', { tenantOnly: true });
    const tenant = operator.tenantId ? await tenantById(operator.tenantId) : null;
    if (!tenant) return jsonError('租户不存在', 404);
    const sp = new URL(req.url).searchParams;
    const range = parseGameReportRange(sp.get('from'), sp.get('to'), tenantDayKey(new Date(), tenantTzOffsetMin(tenant)));
    if (!range.ok) return jsonError(range.error, 400);
    return jsonOk(await gameReport(tenant, range));
  } catch (e) {
    return handleError(e);
  }
}
