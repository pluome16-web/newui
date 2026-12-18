import { adminScope } from '@/lib/adminScope';
import { listAdminWithdrawals } from '@/lib/adminWithdrawalList';
import { jsonOk } from '@/lib/api';

// 顶栏待办条 / 侧栏角标专用的轻量读口(2026-09-06)。
// **口径 = 提现审核页默认筛选的总数**:直接调列表页那个读侧函数、只取 1 行看 total,
// 不在这里另写 where —— 角标数字与列表条数对不上,比没有角标更糟。
export async function GET() {
  try {
    const { tenantFilter } = await adminScope('withdrawals.view', { tenantOnly: true });
    const r = await listAdminWithdrawals({ tenantFilter, status: 'PENDING', page: '1', pageSize: '1' });
    return jsonOk({ count: r.total });
  } catch {
    // 角标不该让任何页面 500 —— 无权限 / 平台侧访问 / 取不到,都当 0。
    return jsonOk({ count: 0 });
  }
}
