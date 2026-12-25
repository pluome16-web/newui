import { z } from 'zod';
import { requireUserEvenIfSiteSuspended } from '@/lib/auth';
import { revokeSession, revokeOtherSessions, getCurrentSessionId } from '@/lib/session';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { securityNotice } from '@/lib/securityNotice';
import { assertNotDemoAccount } from '@/lib/demoAccountGuard';

// 下线设备。两种形态,**用一个显式的判别联合区分,不靠「id 传没传」推断**
// (2026-08-30 加「退出其他所有设备」时定的口径):
//   · { id }        —— 踢掉指定的一条
//   · { all: true } —— 踢掉**除当前设备外**的全部
//
// 靠「有没有传 id」来推断的话,前端某次少传一个字段就会从「踢一条」变成「踢全部」,
// 而两边代码单看都对 —— 本仓库在批量上架那里栽过同一个形状(按钮说 399、实际动了 2361)。
const schema = z.union([
  z.object({ id: z.string().min(1) }),
  z.object({ all: z.literal(true) }),
]);

// **不要求再认证**(2026-08-30 用户拍板)。判据是「这个动作在关门还是拆门」:
// 它只会让所有设备重新登录一次,丢不了账号也丢不了钱。而怀疑被盗号的人需要的是
// **立刻**能踢人,多一道密码校验只是延误。反过来说,攻击者若已持有会话,
// 他能做的远不止踢人(改密码本来就会踢人),所以这里加门也拦不住他。
export async function POST(req: Request) {
  try {
    const user = await requireUserEvenIfSiteSuspended();
    // 演示账号是共享的:开着演示模式的站点上任何访客都能一键登录进来(PRD 2026-09-23-mobile-demo-panel §3.3)。
    await assertNotDemoAccount(user);
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');

    if ('all' in parsed.data) {
      const count = await revokeOtherSessions(user.id, await getCurrentSessionId());
      // 写审计不发通知:被踢的设备下一秒自己就知道了,再发一条站内信只是噪音。
      await writeAudit({
        tenantId: user.tenantId, actorLabel: user.username, action: 'user.sessions_revoke_others',
        targetType: 'user', targetId: user.id, metadata: { count },
      }).catch(() => {});
      void securityNotice('sessions_revoked_all', { tenantId: user.tenantId, userId: user.id, vars: { count: String(count) } });
      return jsonOk({ revoked: true, count });
    }

    await revokeSession(user.id, parsed.data.id);
    return jsonOk({ revoked: true, count: 1 });
  } catch (e) {
    return handleError(e);
  }
}
