import { adminScope } from '@/lib/adminScope';
import { tenantById, tenantTzOffsetMin } from '@/lib/tenant';
import { tenantDayKey } from '@/lib/cashbackPeriods';
import { gameReport } from '@/lib/gameReport';
import { parseGameReportRange } from '@/lib/gameReportSpec';
import { gameReportCsv } from '@/lib/gameReportCsv';
import { writeAudit } from '@/lib/audit';
import { jsonError, handleError } from '@/lib/api';

// 「游戏报表」导出 CSV(PRD 2026-10-05-game-report §3.1)。与页面同一份取数、同列同序。
// 每次导出留审计(谁在什么时候导了哪段日期),先落审计再出文件。
export async function GET(req: Request) {
  try {
    const { operator } = await adminScope('reports.view', { tenantOnly: true });
    const tenant = operator.tenantId ? await tenantById(operator.tenantId) : null;
    if (!tenant) return jsonError('租户不存在', 404);
    const sp = new URL(req.url).searchParams;
    const range = parseGameReportRange(sp.get('from'), sp.get('to'), tenantDayKey(new Date(), tenantTzOffsetMin(tenant)));
    if (!range.ok) return jsonError(range.error, 400);
    const report = await gameReport(tenant, range);
    await writeAudit({
      tenantId: tenant.id,
      actorLabel: operator.email,
      action: 'game_report.export',
      targetType: 'report',
      targetId: 'game-report',
      metadata: { from: range.from, to: range.to, groups: report.groups.length },
    });
    return new Response(gameReportCsv(report), {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="game-report-${range.from}-${range.to}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (e) {
    return handleError(e);
  }
}
