import { withSessionCheck, type SecuritySend } from '@/lib/accountSecurityFlow';
import { v2Security } from '@/lib/v2/api';

/** 新版给流程用的请求:断网有一句话(`V2_NETWORK_ERROR`),会话没了就 `onGone`(去登录页)。 */
export function v2SecuritySend(onGone: () => void): SecuritySend {
  return withSessionCheck(async <T,>(method: 'GET' | 'POST', name: string, body?: object) => {
    const r = await v2Security<T>(method, name, body);
    return r.ok ? r : { ok: false as const, error: r.message, status: r.status };
  }, onGone);
}
