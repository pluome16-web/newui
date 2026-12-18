'use client';
import { ExposureBoard } from './ExposureBoard';

// 盘中敞口看板:原是「六合彩注单」页顶部折叠区的一项,2026-09-14 PO 定拆成独立页;
// 2026-09-17 按玩法族重做(PRD docs/prd/2026-09-17-lottery-exposure-by-family.md),页头随组件一起搬进 ExposureBoard。
export function LotteryExposureClient() {
  return <ExposureBoard />;
}
