import { pageGuard } from '@/lib/adminSession';
import { toJsonSafe } from '@/lib/api';
import { drawReportOverview, type RangeInput } from '@/lib/lotteryDrawReport';
import { QUICK_RANGES, checkRange, type QuickRange } from '@/lib/lotteryDrawReportSpec';
import { LotteryReportsClient } from './LotteryReportsClient';

// 期次数据报表(PRD 2026-09-17-lottery-draw-report):与报表接口同权限 lottery.manage。
// **首屏服务端直出**:读侧与接口 `draw-overview` 是同一个函数,序列化同为 `toJsonSafe`,所以直出与切区间后拉到的同形。
// 区间从地址栏读(单期页「返回总览」带回来源区间);认不出的值一律回落「近 30 天」,不报错(它来自地址栏)。
export default async function LotteryReportsPage({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const op = await pageGuard('lottery.manage', { side: 'tenant' });
  const one = (k: string) => { const v = searchParams[k]; return Array.isArray(v) ? v[0] : v; };
  const quick = one('quick');
  const from = one('from'); const to = one('to');
  let range: RangeInput = { quick: 'last30' };
  if (quick && (QUICK_RANGES as readonly string[]).includes(quick)) range = { quick: quick as QuickRange };
  else if (from && to && checkRange(from, to) === null) range = { from, to };
  const initial = toJsonSafe(await drawReportOverview(op.tenantId!, range));
  return <LotteryReportsClient initial={initial} initialRange={range} />;
}
