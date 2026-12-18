import { adminScope } from '@/lib/adminScope';
import { tenantById } from '@/lib/tenant';
import { playerRewardsView } from '@/lib/adminPlayerRewards';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 单个玩家的返水 / VIP 礼金 / 签到(360 抽屉「奖励」分块,2026-09-05 审计 #7)。只读。
// **不新开权限键**:与 360 画像同一把钥匙(`users.view` + tenantOnly),
// 所以没有 360 抽屉权限的操作员也看不到这一块 —— 抽屉本身就打不开。
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('users.view', { tenantOnly: true });
    const tenant = operator.tenantId ? await tenantById(operator.tenantId) : null;
    if (!tenant) return jsonError('租户不存在', 404);
    const data = await playerRewardsView(tenant, params.id);
    if (!data) return jsonError('用户不存在', 404);
    return jsonOk(data);
  } catch (e) {
    return handleError(e);
  }
}
