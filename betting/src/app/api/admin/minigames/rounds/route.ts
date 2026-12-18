import { adminScope } from '@/lib/adminScope';
import { listMinigameRounds } from '@/lib/minigameAdmin';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 后台「营销 → 小游戏」逐局列表(服务端分页,每页 20 / 50 / 100)。可按游戏筛、按玩家账号或注单号搜。
export async function GET(req: Request) {
  try {
    const { operator } = await adminScope('settings.manage', { tenantOnly: true });
    if (!operator.tenantId) return jsonError('仅租户后台可用', 403);
    const sp = new URL(req.url).searchParams;
    const page = Math.max(1, Math.floor(Number(sp.get('page')) || 1));
    const ps = Number(sp.get('pageSize'));
    const pageSize = ps === 50 || ps === 100 ? ps : 20;
    return jsonOk(await listMinigameRounds({
      tenantId: operator.tenantId, page, pageSize, game: sp.get('game'), q: sp.get('q'),
    }));
  } catch (e) {
    return handleError(e);
  }
}
