import { adminScope } from '@/lib/adminScope';
import { tenantById } from '@/lib/tenant';
import { getProfile360 } from '@/lib/profile360';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 用户 360(五轴实时 + 生命周期 + 标签卡)。单人实时聚合,毫秒级;权限同风险画像。
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('users.view', { tenantOnly: true });
    const tenant = operator.tenantId ? await tenantById(operator.tenantId) : null;
    if (!tenant) return jsonError('租户不存在', 404);
    const profile = await getProfile360(tenant, params.id);
    if (!profile) return jsonError('用户不存在', 404);
    return jsonOk(profile);
  } catch (e) {
    return handleError(e);
  }
}
