// 由 2026-08-13「平台/租户后台地址分离」拆出(PRD `2026-08-12-admin-url-split` 批 C)。
// **拆的是「这一页给谁看、怎么组装」,不是「这个数怎么算、长什么样」** ——
// 展示组件与查询层两侧共用、只搬不抄:抄成两份必然漂,而漂掉的形态是
// 同一笔钱在两个后台长得不一样。
import { pageGuard } from '@/lib/adminSession';
import { widestTenantTzOffsetMin } from '@/lib/reportTz';
import { tzLabel } from '@/lib/dashboardSpec';
import { ReportsClient } from '@/app/admin/reports/ReportsClient';
import { tenantFilterOf } from '@/lib/adminScope';
import { adminReports } from '@/lib/adminReports';
import { toJsonSafe } from '@/lib/api';

// 地址栏里的 view/range 由**服务端**解析一次,再当 props 传给客户端 ——
// 客户端不许再读 `window.location`(那会让服务端与客户端首渲染取到不同的值 = 水合不一致)。
// 合法周期只有 7/30/90,默认 7:**这个默认值必须与客户端一致**,
// 各写一个的话页面上选中的是「7 天」而数据是别的周期。
function parseReportQuery(sp: Record<string, string | string[] | undefined>) {
  const raw = Array.isArray(sp.range) ? sp.range[0] : sp.range;
  const r = Number(raw);
  const view = (Array.isArray(sp.view) ? sp.view[0] : sp.view) || 'overview';
  return { view, range: [7, 30, 90].includes(r) ? r : 7 };
}


// 平台侧「全平台报表」:跨租户经营大盘。财务七视图是 tenantOnly(经营单一租户财务),
// 平台看不到 —— 那不是权限不够,是口径上就不属于平台。
export default async function PlatformReportsPage({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const op = await pageGuard('reports.view', { side: 'platform' });
  // 归日用的时区要**显示出来**(ADR-42 批一):运营看不见「按哪个钟切的」就无从判断。
  // 平台侧取最宽租户日界 —— 窗口取最宽是为了不截掉任何租户的整天。
  const tz = await widestTenantTzOffsetMin();
  const { view, range } = parseReportQuery(searchParams);
  const initialData = toJsonSafe(await adminReports({ tenantFilter: tenantFilterOf(op), rangeDays: range }));
  return <ReportsClient isPlatform tzText={tzLabel(tz)} initialData={initialData} initialView={view} initialRange={range} />;
}
