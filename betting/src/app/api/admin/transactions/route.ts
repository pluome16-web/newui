import { adminScope } from '@/lib/adminScope';
import { listAdminTransactions } from '@/lib/adminTransactionList';
import { jsonOk, handleError } from '@/lib/api';
import { tenantById, tenantTzOffsetMin } from '@/lib/tenant';

// Unified per-player money record: 充值(DepositOrder)+ 提现(Transaction)合并为一份
// 出入金流水,支持按用户名 / 单号 / txHash 查询。加密充值走 DepositOrder(不进
// Transaction 表),故必须两表合并,否则只能看到提现 —— 这正是「交易记录」的用途。
export async function GET(req: Request) {
  try {
    const { tenantFilter, operator } = await adminScope('transactions.view', { tenantOnly: true });
    const sp = new URL(req.url).searchParams;
    // 读侧实现在 `@/lib/adminTransactionList`(2026-08-27 搬出去)—— 页面要服务端直出首屏,
    // 而服务端组件不能 HTTP 调自己的接口。这里只剩「解析参数」。
    // 日期边界按**租户时区**解释(ADR-42)。
    const tenant = operator.tenantId ? await tenantById(operator.tenantId) : null;
    const data = await listAdminTransactions({
      tenantFilter, type: sp.get('type'), user: sp.get('user'), q: sp.get('q'),
      page: sp.get('page'), pageSize: sp.get('pageSize'),
      from: sp.get('from'), to: sp.get('to'),
      tzOffsetMin: tenant ? tenantTzOffsetMin(tenant) : undefined,
    });
    return jsonOk(data);
  } catch (e) {
    return handleError(e);
  }
}
