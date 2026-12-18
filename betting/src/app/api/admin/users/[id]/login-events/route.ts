import { adminScope } from '@/lib/adminScope';
import { tenantById } from '@/lib/tenant';
import { listLoginEvents } from '@/lib/loginAlert';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 后台看某个玩家的近期登录(异地/新设备提醒批,2026-08-06)。
//
// 为什么后台也要有:客服一定会被问「我收到一条提醒,这是我吗」——
// 那一刻运营必须看得到**和玩家完全一样的那份记录**,所以两边走同一个
// `listLoginEvents`,不各写一份查询(两份必然漂,而漂的时刻正是玩家最需要相信我们的时刻)。
//
// **唯一的差别是 `withIp`**:运营多一列脱敏 IP(`203.0.113.*`)。
// 排查确实需要比玩家多一点信息,但不需要完整地址 —— 完整 IP 根本没落库。
//
// 权限同 360 画像(`users.view` + `tenantOnly`):能看画像就能看登录记录,
// 不为它单开一个权限位 —— 多一个没人配的权限位等于这个功能对运营不可达。
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('users.view', { tenantOnly: true });
    const tenant = operator.tenantId ? await tenantById(operator.tenantId) : null;
    if (!tenant) return jsonError('租户不存在', 404);
    const events = await listLoginEvents({
      tenantId: tenant.id, userId: params.id, limit: 20, withIp: true,
    });
    return jsonOk({ events });
  } catch (e) {
    return handleError(e);
  }
}
