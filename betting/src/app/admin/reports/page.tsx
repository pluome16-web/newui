import { pageGuard } from '@/lib/adminSession';
import { reportTzOf } from '@/lib/reportTz';
import { tzLabel } from '@/lib/dashboardSpec';
import { ReportsClient } from './ReportsClient';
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


// 租户侧报表:本租户经营 + 财务七视图,按**本租户时区**归日。
export default async function TenantReportsPage({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const op = await pageGuard('reports.view', { side: 'tenant' });
  // 归日用的时区要**显示出来**(ADR-42 批一):同一笔钱在报表、返水、概览里
  // 属于同一天,是这次迁移买到的东西 —— 但运营看不见「按哪个钟切的」就无从判断。
  const tz = await reportTzOf(op.tenantId ?? '');
  const { view, range } = parseReportQuery(searchParams);
  const initialData = toJsonSafe(await adminReports({ tenantFilter: tenantFilterOf(op), rangeDays: range }));
  return <ReportsClient isPlatform={false} tzText={tzLabel(tz)} initialData={initialData} initialView={view} initialRange={range} />;
}
