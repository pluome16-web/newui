import { adminScope } from '@/lib/adminScope';
import { tenantById } from '@/lib/tenant';
import { getRiskProfile } from '@/lib/riskProfile';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// Full risk profile (score + factor breakdown + stats) for one user in the
// operator's tenant. Read-time aggregation.
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('users.view', { tenantOnly: true });
    const tenant = operator.tenantId ? await tenantById(operator.tenantId) : null;
    if (!tenant) return jsonError('租户不存在', 404);
    const profile = await getRiskProfile(tenant, params.id);
    if (!profile) return jsonError('用户不存在', 404);
    return jsonOk(profile);
  } catch (e) {
    return handleError(e);
  }
}
