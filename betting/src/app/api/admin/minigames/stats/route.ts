import { adminScope } from '@/lib/adminScope';
import { minigameStats, parseStatDays } from '@/lib/minigameAdmin';
import { tenantById, tenantTzOffsetMin } from '@/lib/tenant';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 后台「营销 → 小游戏」按天汇总。租户只取会话里的(tenantOnly),时间窗只许 7/30/90/180 天。
export async function GET(req: Request) {
  try {
    const { operator } = await adminScope('settings.manage', { tenantOnly: true });
    if (!operator.tenantId) return jsonError('仅租户后台可用', 403);
    const tenant = await tenantById(operator.tenantId);
    if (!tenant) return jsonError('租户不存在', 404);
    const days = parseStatDays(new URL(req.url).searchParams.get('days'));
    return jsonOk(await minigameStats({ tenantId: tenant.id, days, tzOffsetMin: tenantTzOffsetMin(tenant) }));
  } catch (e) {
    return handleError(e);
  }
}
