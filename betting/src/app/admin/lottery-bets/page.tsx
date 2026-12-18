import { pageGuard } from '@/lib/adminSession';
import { prisma } from '@/lib/prisma';
import { LotteryBetsClient } from './LotteryBetsClient';

// 六合彩注单查询(独立页):与注单接口同权限 lottery.manage;平台运营不参与租户开奖。
// 地址参数 `drawId` / `userId` 是**初始筛选**(期次数据报表的「看注单」下钻,PRD 2026-09-17-lottery-draw-report §3.6)。
// 期号与用户名由服务端在本租户内查好当 props 传下去 —— 客户端不读 `window.location`(首渲染两边取值不同 = 水合失败);
// 查不到(别的租户的 id、已删的)就当没带,不报错(它来自地址栏)。
export default async function LotteryBetsPage({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const op = await pageGuard('lottery.manage', { side: 'tenant' });
  const tenantId = op.tenantId!;
  const one = (k: string) => { const v = searchParams[k]; return (Array.isArray(v) ? v[0] : v) || undefined; };
  const drawId = one('drawId'); const userId = one('userId');
  const [draw, user] = await Promise.all([
    drawId ? prisma.lotteryDraw.findFirst({ where: { id: drawId, tenantId }, select: { id: true, issue: true } }) : null,
    userId ? prisma.user.findFirst({ where: { id: userId, tenantId }, select: { id: true, username: true } }) : null,
  ]);
  return <LotteryBetsClient initialDraw={draw} initialUser={user} />;
}
