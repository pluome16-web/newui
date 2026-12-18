import { adminScope } from '@/lib/adminScope';
import { hasPermission } from '@/lib/adminSession';
import { loadClosePage } from '@/lib/reconBalanceSheetPage';
import { CLOSE_LINK_PERMISSIONS, parseCloseQuery } from '@/lib/reconBalanceSheetViewSpec';
import { jsonOk, jsonError, handleError } from '@/lib/api';

/**
 * 余额调节页(T15 第③段,PRD T10 页):`GET ?from=&to=&channel=&outcome=`。**只读、不动钱、不现算** ——
 * 读第②段落好的 `ReconBalanceSheet`。权限 `recon.manage`;租户只信会话(`tenantOnly`),不收任何租户参数。
 */
export async function GET(req: Request) {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const parsed = parseCloseQuery(Object.fromEntries(new URL(req.url).searchParams));
    if (!parsed.ok) return jsonError(parsed.reason);
    const granted = new Set<string>(CLOSE_LINK_PERMISSIONS.filter((k) => hasPermission(operator, k)));
    return jsonOk(await loadClosePage(operator.tenantId!, parsed.query, granted));
  } catch (e) {
    return handleError(e);
  }
}
