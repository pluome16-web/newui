import { adminScope } from '@/lib/adminScope';
import { hasPermission } from '@/lib/adminSession';
import { pendingCountFor } from '@/lib/approvals';
import { jsonOk } from '@/lib/api';

// 侧栏角标专用的轻量读口。**口径来自审批自己的读侧函数**,不在这里重算 ——
// 角标数字与列表条数对不上,比没有角标更糟。
export async function GET() {
  try {
    const { operator } = await adminScope(undefined, { tenantOnly: true });
    if (!hasPermission(operator, 'approvals.review')) return jsonOk({ count: 0 });
    return jsonOk({ count: await pendingCountFor(operator.tenantId!, operator.id) });
  } catch {
    // 角标不该让任何页面 500 —— 取不到就当 0(平台侧访问也走这里)。
    return jsonOk({ count: 0 });
  }
}
