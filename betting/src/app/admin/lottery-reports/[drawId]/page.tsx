import { pageGuard } from '@/lib/adminSession';
import { toJsonSafe } from '@/lib/api';
import { drawReportDetail, LotteryReportError } from '@/lib/lotteryDrawReport';
import { DrawDetailClient, type DetailView } from './DrawDetailClient';

// 单期复盘(PRD 2026-09-17-lottery-draw-report §3.5 页 2)。不进菜单,侧栏高亮父菜单「期次数据报表」
// (`selectMenuPath` 按路径前缀选中)。首屏服务端直出,读侧与接口 `draw-detail` 同一个函数。
// 别的租户的 drawId / 不存在的 id → 页面说「期次不存在」,不 404 白屏。
export default async function DrawDetailPage({ params, searchParams }: {
  params: { drawId: string };
  searchParams: Record<string, string | string[] | undefined>;
}) {
  const op = await pageGuard('lottery.manage', { side: 'tenant' });
  // 「返回总览」带回来源区间:只透传总览认得的三个键,其余丢掉。
  const back = new URLSearchParams();
  for (const k of ['quick', 'from', 'to']) {
    const v = searchParams[k];
    const s = Array.isArray(v) ? v[0] : v;
    if (s) back.set(k, s);
  }
  let detail: DetailView | null = null;
  let error: string | null = null;
  try {
    detail = toJsonSafe(await drawReportDetail(op.tenantId!, params.drawId)) as DetailView;
  } catch (e) {
    if (!(e instanceof LotteryReportError)) throw e;
    error = e.message;
  }
  return <DrawDetailClient detail={detail} error={error} backHref={`/admin/lottery-reports${back.toString() ? `?${back.toString()}` : ''}`} />;
}
