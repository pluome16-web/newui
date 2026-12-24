import { requireUser } from '@/lib/auth';
import { tenantById } from '@/lib/tenant';
import { playerBets, validBetsCursor } from '@/lib/playerBets';
import { BET_PERIODS, BET_PERIOD_DEFAULT, BET_STATUSES, BET_TYPES, pickKey } from '@/lib/playerBetView';
import { jsonOk, jsonError, handleError } from '@/lib/api';

export const dynamic = 'force-dynamic';

/**
 * 玩家自己的投注记录(只读,一页 20 条,游标翻页)。查谁**只从会话取** —— 地址里带 userId / tenantId 没人读。
 * 认不得的筛选值 / 坏游标一律 400,不当成「全部」/「第一页」悄悄给错的结果。
 */
export async function GET(req: Request) {
  try {
    const user = await requireUser();
    const tenant = await tenantById(user.tenantId);
    if (!tenant) return jsonError('租户不存在', 404);

    const sp = new URL(req.url).searchParams;
    const type = pickKey(BET_TYPES, sp.get('type'), 'all');
    const status = pickKey(BET_STATUSES, sp.get('status'), 'all');
    const days = pickKey(BET_PERIODS, sp.get('days'), BET_PERIOD_DEFAULT);
    if (!type || !status || !days) return jsonError('筛选条件不对，请刷新页面再试', 400);
    const cursor = sp.get('cursor') || null;
    if (cursor && !validBetsCursor(cursor)) return jsonError('翻页位置失效了，请刷新页面再试', 400);

    return jsonOk(await playerBets(tenant, user.id, { type, status, days, cursor }));
  } catch (e) {
    return handleError(e);
  }
}
