import { v2Addresses, v2Profile } from '@/lib/v2/api';
import type { AddressReply, AddressSend } from '@/components/wallet/addressBook';

/**
 * 新版给收款地址簿用的请求:断网有一句话(`V2_NETWORK_ERROR`),会话没了就 `onGone`(去登录页)。
 * 401 有两种意思:列表的 401 = 没登录;加 / 删的 401 多半是「支付密码错误」—— 所以再问一次资料接口,它也 401 才算会话没了。
 */
export function v2AddressSend(onGone: () => void): AddressSend {
  return async <T,>(method: 'GET' | 'POST' | 'DELETE', body?: object): Promise<AddressReply<T>> => {
    const r = await v2Addresses<T>(method, body);
    if (r.ok) return r;
    if (r.status === 401) {
      const me = method === 'GET' ? r : await v2Profile();
      if (!me.ok && me.status === 401) onGone();
    }
    return { ok: false, error: r.message, status: r.status };
  };
}
