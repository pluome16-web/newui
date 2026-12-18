import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { jsonOk, handleError } from '@/lib/api';

// 「我的投注」期数筛选的下拉选项:这个玩家**投注过的全部期数**(新的在前)。
//
// 原来选项从列表当前已加载的那一页里派生 —— 服务端分页之后只剩最近 20 注涉及的几期,
// 更早投过的期选不到;选中某一期后列表只剩这一期,下拉里其它期也一起消失。
// 所以选项单独取,不跟列表的分页与筛选走。
// 量:一个玩家投过的期数随期次数线性增长(六合彩一年约 150 期),不分页。tenant+user 双作用域。
export async function GET() {
  try {
    const user = await requireUser();
    const groups = await prisma.lotteryBet.groupBy({
      by: ['drawId'],
      where: { tenantId: user.tenantId, userId: user.id },
    });
    const draws = await prisma.lotteryDraw.findMany({
      where: { tenantId: user.tenantId, id: { in: groups.map((g) => g.drawId) } },
      select: { issue: true },
      orderBy: { closeAt: 'desc' },
    });
    return jsonOk({ issues: [...new Set(draws.map((d) => d.issue))] });
  } catch (e) {
    return handleError(e);
  }
}
