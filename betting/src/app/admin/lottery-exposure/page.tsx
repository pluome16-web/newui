import { pageGuard } from '@/lib/adminSession';
import { LotteryExposureClient } from './LotteryExposureClient';

// 盘中敞口看板(独立页,2026-09-14 PO 定从「六合彩注单」页拆出):与报表接口同权限 lottery.manage。
export default async function LotteryExposurePage() {
  await pageGuard('lottery.manage', { side: 'tenant' });
  return <LotteryExposureClient />;
}
