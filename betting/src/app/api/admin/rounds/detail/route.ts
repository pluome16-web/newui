import { adminScope } from '@/lib/adminScope';
import { getAdminRoundDetail } from '@/lib/adminRoundDetail';
import { jsonOk, jsonError, handleError } from '@/lib/api';

/**
 * 单局详情(注单页的抽屉)。
 *
 * 隔离两道:`adminScope('rounds.view', { tenantOnly: true })` 拿作用域,
 * 读侧再把 `tenantId` 写进查询条件 —— 拿**别的租户**的行键过来查不到,回 404。
 * 只按权限放行而不把租户写进 where 的话,知道键就能读到别家的局(IDOR)。
 */
export async function GET(req: Request) {
  try {
    const { tenantFilter } = await adminScope('rounds.view', { tenantOnly: true });
    const key = new URL(req.url).searchParams.get('key') ?? '';
    if (!key) return jsonError('缺少局标识');
    const detail = await getAdminRoundDetail({ tenantFilter, key });
    if (!detail) return jsonError('找不到这一局', 404);
    return jsonOk({ detail });
  } catch (e) {
    return handleError(e);
  }
}
