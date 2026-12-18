import { adminScope } from '@/lib/adminScope';
import { tenantById } from '@/lib/tenant';
import { memberOfTenant } from '@/lib/adminMemberLedger';
import { memberFundsSummary } from '@/lib/adminMemberFunds';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 用户详情「资金汇总」(PRD 2026-10-03-member-funds-and-ledger §3.1)。只读。
// 会员先按会话里的租户查归属再取数 —— 来源只信会话,不信传参。
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('users.view', { tenantOnly: true });
    const tenant = operator.tenantId ? await tenantById(operator.tenantId) : null;
    if (!tenant) return jsonError('租户不存在', 404);
    const member = await memberOfTenant(tenant.id, params.id);
    if (!member) return jsonError('用户不存在', 404);
    return jsonOk(await memberFundsSummary(tenant, member.id));
  } catch (e) {
    return handleError(e);
  }
}
