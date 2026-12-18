import { pageGuard } from '@/lib/adminSession';
import { ProviderSettlementClient } from './ProviderSettlementClient';

export const dynamic = 'force-dynamic';

// 游戏方结算(平台侧独立页,2026-07-28 用户拍板不并入报表页)。
// **仅平台**:`op.tenantId == null` —— 这是平台↔游戏方的商务数据(GGR/分成/应付),
// 租户超管虽然也有 reports.view,但不该看见公司间的分成。接口层另有一道同样的闸。
export default async function ProviderSettlementPage() {
  await pageGuard('reports.view', { side: 'platform' });
  return <ProviderSettlementClient />;
}
