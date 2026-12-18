import { adminScope } from '@/lib/adminScope';
import { hasPermission } from '@/lib/adminSession';
import { traceFunds } from '@/lib/fundsTrace';
import { TRACE_LINK_PERMISSIONS } from '@/lib/fundsTraceSpec';
import { jsonOk, jsonError, handleError } from '@/lib/api';

/**
 * 资金追踪(T19a,PRD §5.1 T9):`GET ?type=hash|order|player|address&q=`。**只读、不动钱。**
 * 权限 `deposits.view`(PO 定,D-598)—— 客服查「钱到哪一步了」;租户只信会话(`tenantOnly`),不收任何租户参数。
 * 返回体只含纯层白名单字段(审计操作员邮箱 / IP、审批确认内容、风控痕迹、差错单评论与附件一律不出)。
 */
export async function GET(req: Request) {
  try {
    const { operator } = await adminScope('deposits.view', { tenantOnly: true });
    const sp = new URL(req.url).searchParams;
    const granted = new Set<string>(TRACE_LINK_PERMISSIONS.filter((k) => hasPermission(operator, k)));
    const result = await traceFunds({ tenantId: operator.tenantId!, type: sp.get('type'), q: sp.get('q'), granted });
    if (!result.ok) return jsonError(result.reason);
    return jsonOk({ query: result.query, nodes: result.nodes, players: result.players, notices: result.notices, emptyText: result.emptyText });
  } catch (e) {
    return handleError(e);
  }
}
