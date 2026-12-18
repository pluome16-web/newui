import { adminScope } from '@/lib/adminScope';
import { ordersForUser, ORDER_COVERAGE_NOTE } from '@/lib/cryptogameOrders';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 某玩家的三方注单明细(客服用)。
//
// 权限:`users.view` —— 与 360 抽屉同一把钥匙。这里**没有**像画像摘要那样分成两把,
// 因为它是纯读、不花钱、不调外部接口(数据早已落库),没有需要额外收紧的动作面。
//
// 隔离:`tenantFilter` 决定能看哪个租户的人;平台身份也必须显式带上目标租户,
// 不允许「不带租户条件查一个 userId」——那是跨租户读的经典形态。
export const dynamic = 'force-dynamic';

export async function GET(req: Request, { params }: { params: { id: string } }) {
  try {
    const { tenantFilter } = await adminScope('users.view');
    const url = new URL(req.url);
    const roundRef = url.searchParams.get('round') ?? undefined;

    // 先按作用域确认这个人是谁的,再用**他自己的租户**去查注单 ——
    // 不拿请求里的任何标识当作用域来源。
    const { prisma } = await import('@/lib/prisma');
    const user = await prisma.user.findFirst({
      where: { id: params.id, ...tenantFilter },
      select: { id: true, tenantId: true },
    });
    if (!user) return jsonError('玩家不存在', 404);

    const orders = await ordersForUser(user.tenantId, user.id, { roundRef });
    // **不返回「玩法偏好」**:360 抽屉已有「主玩项」卡片(profile360 走账本聚合,三方已覆盖),
    // 再给一份口径不同的会让同一个信息在一屏里出现两次且对不上。
    return jsonOk({ orders, coverageNote: ORDER_COVERAGE_NOTE });
  } catch (e) {
    return handleError(e);
  }
}
