import { pageGuard } from '@/lib/adminSession';
import { tenantById, tenantTzOffsetMin } from '@/lib/tenant';
import { tenantDayKey } from '@/lib/cashbackPeriods';
import { gameReport } from '@/lib/gameReport';
import { parseGameReportRange } from '@/lib/gameReportSpec';
import { toJsonSafe } from '@/lib/api';
import { GameReportClient } from './GameReportClient';

// 「统计报表 → 游戏报表」(PRD 2026-10-05-game-report,客户问题 6):按场馆 → 子游戏看 RTP 与抽佣率。
// 首屏服务端直出最近 7 天(含今天),日期按**站点时区**算好再传下去(浏览器所在时区可能不同)。
export default async function GameReportPage() {
  const op = await pageGuard('reports.view', { tenantOnly: true });
  const tenant = op.tenantId ? await tenantById(op.tenantId) : null;
  if (!tenant) return <GameReportClient initial={null} />;
  const range = parseGameReportRange(null, null, tenantDayKey(new Date(), tenantTzOffsetMin(tenant)));
  const initial = range.ok ? toJsonSafe(await gameReport(tenant, range)) : null;
  return <GameReportClient initial={initial} />;
}
