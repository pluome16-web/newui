import { pageGuard } from '@/lib/adminSession';
import { SolvencyOverviewClient } from './SolvencyOverviewClient';

export default async function PlatformSolvencyPage() {
  await pageGuard('tenants.manage');
  // 数据由客户端拉(与租户对账页同一套路):这一页要「刷新」按钮,
  // 而它读的是调度器写的状态行,首屏直出与客户端各写一遍反而容易漂。
  return <SolvencyOverviewClient />;
}
