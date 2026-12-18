import { requireUser } from '@/lib/auth';
import { tenantById } from '@/lib/tenant';
import { getCheckinStatus, claimCheckin } from '@/lib/checkin';
import { jsonOk, handleError } from '@/lib/api';

export async function GET() {
  try {
    const user = await requireUser();
    const tenant = await tenantById(user.tenantId);
    const status = await getCheckinStatus(user.id, tenant?.config ?? null);
    return jsonOk(status);
  } catch (e) {
    return handleError(e);
  }
}

export async function POST() {
  try {
    const user = await requireUser();
    const tenant = await tenantById(user.tenantId);
    const result = await claimCheckin(user.id, user.tenantId, tenant?.config ?? null);
    return jsonOk(result);
  } catch (e) {
    return handleError(e);
  }
}
