import { destroySession } from '@/lib/session';
import { getUserEvenIfSiteSuspended } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { AnalyticsEvents } from '@/lib/analyticsEvents';
import { jsonOk, handleError } from '@/lib/api';
import { currentVisitId } from '@/lib/visit';

export async function POST() {
  try {
    // **先取人,再销毁会话** —— 顺序反了就永远拿不到是谁登出的(会话没了,
    // 取人函数返回 null,埋点静默变成"零条登出事件"而接口照常返回成功)。
    const user = await getUserEvenIfSiteSuspended();
    await destroySession();
    if (user) {
      // 埋点不挡登出:即使事件写失败,会话也已经销毁了,这才是玩家要的结果。
      AnalyticsEvents.userLogout(prisma, { tenantId: user.tenantId, userId: user.id, visitId: currentVisitId() }).catch(() => {});
    }
    return jsonOk({ loggedOut: true });
  } catch (e) {
    return handleError(e);
  }
}
