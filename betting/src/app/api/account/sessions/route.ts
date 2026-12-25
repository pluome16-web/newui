import { requireUserEvenIfSiteSuspended } from '@/lib/auth';
import { listSessions, getCurrentSessionId } from '@/lib/session';
import { deviceIdentity, maskIp } from '@/lib/loginDeviceSpec';
import { jsonOk, handleError } from '@/lib/api';

// 玩家当前在线的会话。
//
// **设备名与 IP 在服务端格式化,与登录历史用同一套函数**(2026-08-06 实机验收改)。
// 改之前这里返回原始 UA 与完整 IP,而登录历史返回「Chrome · macOS」+ 不给 IP ——
// 两者被合进同一个弹层之后,**同一台设备在上下两半长得完全不一样**:
// 上半一串 `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Ap…` 加一个完整 IP,
// 下半一句人话。玩家看到的是两条互相对不上的记录,而它们说的是同一件事。
//
// 格式化必须在**服务端**做:`loginDeviceSpec` 依赖 `node:crypto`,
// 进客户端组件会让打包面守卫红(那道守卫是一次生产停机换来的)。
export async function GET() {
  try {
    const user = await requireUserEvenIfSiteSuspended();
    const [sessions, currentId] = await Promise.all([listSessions(user.id), getCurrentSessionId()]);
    return jsonOk({
      sessions: sessions.map((s) => ({
        id: s.id,
        // 人话标签,与登录历史同源
        deviceLabel: deviceIdentity(s.userAgent).label,
        // 脱敏后的 IP,与登录历史同一口径(玩家不需要看到完整地址)
        ipMasked: maskIp(s.ip),
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
        current: s.id === currentId,
      })),
    });
  } catch (e) {
    return handleError(e);
  }
}
