import { requireUser } from '@/lib/auth';
import { tenantById } from '@/lib/tenant';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { referralDailyEarningsPage, referralInviteesPage } from '@/lib/referralPlayerLists';

// 推广页两张明细表的「加载更多」(2026-09-11,返佣盘点 #6)。首屏由 `/api/account/referrals` 出,
// 这里出后面的页 —— 读侧是同一份实现(`referralPlayerLists`)。
// 只看自己的:推广人 = 当前会话的玩家,租户 = 会话的租户,**不接受传参指定任何人**。
export async function GET(req: Request) {
  try {
    const user = await requireUser();
    const sp = new URL(req.url).searchParams;
    const cursor = sp.get('cursor') || null;
    const kind = sp.get('kind');
    // 佣金明细按天(2026-09-17 新规则):游标是上一页最后一天的 YYYY-MM-DD。
    if (kind === 'earnings') return jsonOk(await referralDailyEarningsPage(user.tenantId, user.id, cursor));
    // 「有效邀请」标记要租户门槛才判得出来,所以这一支才取 tenant(佣金那一支用不上,不白取一次)。
    if (kind === 'invitees') return jsonOk(await referralInviteesPage(await tenantById(user.tenantId), user.tenantId, user.id, cursor));
    return jsonError('参数错误', 400);
  } catch (e) {
    return handleError(e);
  }
}
