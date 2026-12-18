import { requireUser } from '@/lib/auth';
import { tenantById } from '@/lib/tenant';
import { claimReferral } from '@/lib/referrals';
import { fromMinorUnits } from '@/lib/money';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// Claim pending referral commission into the withdrawable balance (once over the
// tenant's minimum threshold).
export async function POST() {
  try {
    const user = await requireUser();
    const tenant = await tenantById(user.tenantId);
    if (!tenant) return jsonError('租户不存在', 404);
    const claimed = await claimReferral(tenant, user.id);
    return jsonOk({
      claimed: claimed.map((c) => ({ currency: c.currency, amount: fromMinorUnits(c.amount, c.currency) })),
    });
  } catch (e) {
    return handleError(e);
  }
}
