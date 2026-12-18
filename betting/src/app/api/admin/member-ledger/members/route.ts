import { adminScope } from '@/lib/adminScope';
import { searchMembers } from '@/lib/adminMemberLedger';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 会员账变页的选人框(PRD 2026-10-03-member-funds-and-ledger §3.2)。按用户名 / 完整玩家编号找人,最多 10 个。
export async function GET(req: Request) {
  try {
    const { operator } = await adminScope('transactions.view', { tenantOnly: true });
    if (!operator.tenantId) return jsonError('租户不存在', 404);
    const q = new URL(req.url).searchParams.get('q') ?? '';
    return jsonOk({ members: await searchMembers(operator.tenantId, q) });
  } catch (e) {
    return handleError(e);
  }
}
