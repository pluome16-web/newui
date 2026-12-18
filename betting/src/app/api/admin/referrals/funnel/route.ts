import { adminScope } from '@/lib/adminScope';
import { referralFunnel } from '@/lib/referrals';
import { jsonOk, handleError } from '@/lib/api';

// Referral conversion funnel (invited -> deposited -> active -> commissioned)
// plus per-referrer breakdown. Tenant-scoped.
export async function GET() {
  try {
    const { operator } = await adminScope('referrals.view', { tenantOnly: true });
    const funnel = await referralFunnel(operator.tenantId!);
    return jsonOk(funnel);
  } catch (e) {
    return handleError(e);
  }
}
