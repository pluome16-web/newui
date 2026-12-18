import { adminScope } from '@/lib/adminScope';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { reportTzOf } from '@/lib/reportTz';
import { tenantDayStr } from '@/lib/reconEvidenceSpec';
import { resolveOverviewRange, overviewDays } from '@/lib/reconOverviewSpec';
import { reconOverviewBoard, reconOverviewTodos, depositWithdrawalByStatus } from '@/lib/reconOverview';
import { reconExceptionMetrics, confirmedUnrecoverableByChannel, confirmedUnrecoverableTotalAll } from '@/lib/reconOverviewMetrics';
import { autoMatchRateOf } from '@/lib/reconOverviewMetricsSpec';
import { listTenantReconSources } from '@/lib/reconSourceList';

/**
 * 「对账总览」页的读接口(T18 第①段,战役「对账优化」,PRD §5.1 T1 页)。**只读、不判定、不处置**。
 *
 * `GET ?from=<日>&to=<日>`
 * - 起止都不给 = 最近 30 天(按**租户时区**算「今天」);只给一头 / 跨度超过 31 天 = 400(校验与各对账页同一个函数);
 * - 权限 `recon.manage`;租户只取会话(`tenantOnly: true`),不收任何租户参数;
 * - 下发六块:待办(差错台 `viewCounts`)· 日历与维度卡片(同一份格子)· 充提按状态三栏(原「对账管理」接口
 *   `funds/route.ts` 的三个 groupBy 原样搬来,旧接口已删)。口径见 `reconOverviewSpec.ts`,取数见 `reconOverview.ts`。
 * - 第②段加两块,**挂在同一个接口**(不另开子接口:页面一次取齐,金额指标的自动匹配率就是用日历这份格子算的,
 *   拆开要么多取一次日历、要么两份格子对不上):
 *   `metrics` 金额指标(`reconOverviewMetrics.ts` / 纯层 `reconOverviewMetricsSpec.ts`;趋势与日历同一个区间)·
 *   `sources` 数据源块(`reconSourceList.ts`;key 只有「已配置 / 未配置 / 来源」,原文不经过这条路径)。
 */
export async function GET(req: Request) {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const tenantId = operator.tenantId!;
    const sp = new URL(req.url).searchParams;
    const tzOffsetMin = await reportTzOf(tenantId);
    const range = resolveOverviewRange({ from: sp.get('from'), to: sp.get('to') }, tenantDayStr(new Date(), tzOffsetMin));
    if (!range.ok) return jsonError(range.error);
    const [board, todos, funds, exc, unrecoverable, unrecoverableTotal, sources] = await Promise.all([
      reconOverviewBoard(tenantId, { from: range.from, to: range.to }),
      reconOverviewTodos(tenantId, operator.id),
      depositWithdrawalByStatus(tenantId),
      reconExceptionMetrics(tenantId, { from: range.from, to: range.to, days: overviewDays(range.from, range.to) }, tzOffsetMin),
      confirmedUnrecoverableByChannel(tenantId),
      confirmedUnrecoverableTotalAll(tenantId),
      listTenantReconSources(tenantId),
    ]);
    const metrics = { ...exc, unrecoverable, unrecoverableTotal, autoMatch: autoMatchRateOf(board.dimensions) };
    return jsonOk({ tzOffsetMin, todos, board, funds, metrics, sources });
  } catch (e) {
    return handleError(e);
  }
}
