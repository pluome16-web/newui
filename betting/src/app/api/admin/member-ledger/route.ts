import { adminScope } from '@/lib/adminScope';
import { tenantById, tenantTzOffsetMin } from '@/lib/tenant';
import { listMemberLedger } from '@/lib/adminMemberLedger';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 后台「会员账变」列表(PRD 2026-10-03-member-funds-and-ledger §3.2)。只读,服务端分页。
// 会员必选:每行的变动前 / 后余额要从这个会员的第一笔累加,没有会员算不出来(PRD §10)。
// 日期边界按**站点时区**解释(ADR-42)。
export async function GET(req: Request) {
  try {
    const { operator } = await adminScope('transactions.view', { tenantOnly: true });
    const tenant = operator.tenantId ? await tenantById(operator.tenantId) : null;
    if (!tenant) return jsonError('租户不存在', 404);
    const sp = new URL(req.url).searchParams;
    const userId = (sp.get('userId') || '').trim();
    if (!userId) return jsonError('请先选择会员', 400);
    const data = await listMemberLedger({
      tenantId: tenant.id, tzOffsetMin: tenantTzOffsetMin(tenant), userId,
      category: sp.get('category'), from: sp.get('from'), to: sp.get('to'),
      page: sp.get('page'), pageSize: sp.get('pageSize'),
    });
    return jsonOk(data);
  } catch (e) {
    return handleError(e);
  }
}
