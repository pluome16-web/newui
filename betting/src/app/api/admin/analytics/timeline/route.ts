import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { userTimeline } from '@/lib/analyticsQuery';
import { checkWindow, DEFAULT_WINDOW_DAYS } from '@/lib/analyticsSpec';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 单个玩家的行为时间线(用户 360 抽屉用)。
//
// 两道闸叠加,缺一不可:
//   ① `analytics.view` —— 看行为轨迹这件事本身要单独授权;
//   ② `users.view` —— 抽屉本来就要它,不能因为多了个新权限反而绕过旧的;
//   ③ `tenantOnly` —— 口径⑤,平台侧不给单人明细。

export async function GET(req: Request) {
  try {
    const { operator } = await adminScope('analytics.view', { tenantOnly: true });
    // **两个权限都要**:只判新的会让"有 analytics.view 但没有 users.view 的角色"
    // 从这条路看到用户数据,而用户列表那边是进不去的 —— 权限面出现缺口。
    const { hasPermission } = await import('@/lib/adminSession');
    if (!hasPermission(operator, 'users.view')) return jsonError('无权查看用户', 403);

    const params = new URL(req.url).searchParams;
    const userId = params.get('userId')?.trim();
    if (!userId) return jsonError('缺少 userId');

    const w = checkWindow(Number(params.get('days') ?? DEFAULT_WINDOW_DAYS));
    if (!w.ok) return jsonError(w.reason);

    // **先确认这个人是本租户的** —— 不校验的话,拿到别的租户的 userId 就能查到他的行为。
    // (`userTimeline` 内部也带租户作用域,查不出东西;但这里显式拒绝,给出的是
    // "无权"而不是"查无数据",后者会让越权尝试看起来像正常的空结果。)
    const u = await prisma.user.findFirst({ where: { id: userId, tenantId: operator.tenantId! }, select: { id: true } });
    if (!u) return jsonError('用户不存在或不属于本租户', 404);

    const rows = await userTimeline(operator.tenantId!, userId, w.days);
    return jsonOk({ days: w.days, rows });
  } catch (e) {
    return handleError(e);
  }
}
