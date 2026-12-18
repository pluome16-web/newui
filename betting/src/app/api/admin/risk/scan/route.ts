import { adminScope } from '@/lib/adminScope';
import { tenantById } from '@/lib/tenant';
import { scanMultiAccount } from '@/lib/risk';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// Manual multi-account/same-device sweep for the operator's own tenant. Groups
// recent sessions by IP[+UA], raises multi_account flags for qualifying clusters,
// and returns the clusters for display.
export async function POST() {
  try {
    const { operator: admin } = await adminScope('risk.resolve', { tenantOnly: true });
    const tenant = await tenantById(admin.tenantId ?? '');
    if (!tenant) return jsonError('租户不存在', 404);

    const { clusters, flagged } = await scanMultiAccount(tenant);
    await writeAudit({ tenantId: tenant.id, actorLabel: admin.email, action: 'risk.scan', targetType: 'tenant', targetId: tenant.id, metadata: { clusters: clusters.length, flagged } });
    return jsonOk({ clusters, flagged });
  } catch (e) {
    return handleError(e);
  }
}
