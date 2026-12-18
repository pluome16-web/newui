import { adminScope } from '@/lib/adminScope';
import { historyOverview } from '@/lib/analyticsQuery';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 超过保留期的行为数据(来自 UserDayStat 日聚合)。
//
// 与另外四条分析接口同一套约束:`analytics.view` 单独权限 + **租户侧独有**
// (平台侧不给逐玩家行为,见 PRD §隐私三道措施)。
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const { operator, isPlatform } = await adminScope('analytics.view');
    if (isPlatform) return jsonError('本页只在租户后台提供', 403);
    return jsonOk(await historyOverview(operator.tenantId!));
  } catch (e) {
    return handleError(e);
  }
}
