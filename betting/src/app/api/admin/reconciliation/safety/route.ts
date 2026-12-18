import { adminScope } from '@/lib/adminScope';
import { hasPermission } from '@/lib/adminSession';
import { loadSafetyPage } from '@/lib/reconSafetyPage';
import { CLOSE_LINK_PERMISSIONS } from '@/lib/reconBalanceSheetViewSpec';
import { jsonOk, handleError } from '@/lib/api';

/**
 * 资金安全页(T28,战役「对账优化」,PRD §5.1 T6 页):`GET`,**只读**。偿付(读快照,与平台偿付页同一份)·
 * 账本四类计数与明细 · D20 未关闭计数 · D22 最近一天结论计数。权限 `recon.manage`;
 * 租户只信会话(`tenantOnly`),不收任何租户参数。取数与页面首屏同一个 `loadSafetyPage`。
 */
export async function GET() {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const granted = new Set<string>(CLOSE_LINK_PERMISSIONS.filter((k) => hasPermission(operator, k)));
    return jsonOk(await loadSafetyPage(operator.tenantId!, granted));
  } catch (e) {
    return handleError(e);
  }
}
