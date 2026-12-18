import { adminScope } from '@/lib/adminScope';
import { tenantById, tenantTzOffsetMin } from '@/lib/tenant';
import { exportMemberLedger } from '@/lib/adminMemberLedger';
import { memberLedgerCsv } from '@/lib/memberLedgerCsv';
import { writeAudit } from '@/lib/audit';
import { jsonError, handleError } from '@/lib/api';

// 后台「会员账变」导出 CSV(PRD 2026-10-03-member-funds-and-ledger §3.2)。
// 筛选与列表同一份解析;超过上限直接拒绝(`MemberLedgerExportTooLargeError`,人话透出),不截断。
// 每次导出留审计:这份文件离开系统之后我方就管不着了,谁在什么时候导了谁的哪段账变必须留下来。
export async function GET(req: Request) {
  try {
    const { operator } = await adminScope('transactions.view', { tenantOnly: true });
    const tenant = operator.tenantId ? await tenantById(operator.tenantId) : null;
    if (!tenant) return jsonError('租户不存在', 404);
    const sp = new URL(req.url).searchParams;
    const userId = (sp.get('userId') || '').trim();
    if (!userId) return jsonError('请先选择会员', 400);
    const tzOffsetMin = tenantTzOffsetMin(tenant);
    const from = sp.get('from');
    const to = sp.get('to');
    const { member, rows, total } = await exportMemberLedger({
      tenantId: tenant.id, tzOffsetMin, userId, category: sp.get('category'), from, to,
    });

    await writeAudit({
      tenantId: tenant.id,
      actorLabel: operator.email,
      action: 'member_ledger.export',
      targetType: 'user',
      targetId: member.id,
      metadata: { username: member.username, rows: rows.length, total, from: from ?? null, to: to ?? null, category: sp.get('category') ?? null },
    });

    const stamp = new Date().toISOString().slice(0, 10);
    return new Response(memberLedgerCsv(rows, tzOffsetMin), {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="member-ledger-${stamp}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (e) {
    return handleError(e);
  }
}
