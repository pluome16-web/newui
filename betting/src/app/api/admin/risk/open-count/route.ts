import { adminScope } from '@/lib/adminScope';
import { countOpenRiskFlags } from '@/lib/adminRiskList';
import { jsonOk } from '@/lib/api';

// 顶栏待办条「风控待处理」/ 侧栏「风控告警」角标专用的轻量读口(2026-09-18 战役「风控与审计整改」T04)。
// **口径 = 风控告警页标签角标那一份**:直接调 `countOpenRiskFlags`,不在这里另写 where ——
// 顶栏说 12 条、点进去角标写 11 条,比没有这一项更糟。
// 只收租户侧(决定 8:风控告警将收成租户专属),平台侧访问与无权限一样回 0。
export async function GET() {
  try {
    const { tenantFilter } = await adminScope('risk.view', { tenantOnly: true });
    return jsonOk({ count: await countOpenRiskFlags(tenantFilter) });
  } catch {
    // 角标不该让任何页面 500 —— 无权限 / 平台侧访问 / 取不到,都当 0。
    return jsonOk({ count: 0 });
  }
}
