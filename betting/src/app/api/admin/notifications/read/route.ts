import { getOperator } from '@/lib/adminSession';
import { countUnreadForOperator, markAllReadForOperator, markRead } from '@/lib/notifications';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// Mark the operator's notifications read: { ids: string[] } or { all: true }.
export async function POST(req: Request) {
  try {
    const op = await getOperator();
    if (!op) return jsonError('未登录', 401);
    if (op.tenantId === null) return jsonOk({ unread: 0 });
    const body = (await req.json().catch(() => ({}))) as { ids?: string[]; all?: boolean };
    // 「全部已读」按全量未读标(不是列表里露出来的那 50 条):未读数是全量口径,只标露出来的会留下一截。
    if (body.all) await markAllReadForOperator(op.tenantId, op.id);
    else await markRead(op.id, Array.isArray(body.ids) ? body.ids : []);
    return jsonOk({ unread: await countUnreadForOperator(op.tenantId, op.id) });
  } catch (e) {
    return handleError(e);
  }
}
