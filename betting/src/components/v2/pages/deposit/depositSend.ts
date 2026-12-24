import { v2DepositCatalog, v2DepositIssue, v2DepositOrders, v2DepositRescan } from '@/lib/v2/api';
import type { DepositReply, DepositSend } from '@/components/wallet/depositFlow';

/**
 * 新版给充值流程用的请求:断网有一句话(`V2_NETWORK_ERROR`);取地址 / 下单 / 重试 / 查到账时会话没了就 `onGone`(去登录页)。
 * 下单带上来源标记 `from: 'v2'` —— 服务端据此决定付完款跳回新版还是旧站;重试沿用建单时的来源,不用带。
 */
export function v2DepositSend(onGone: () => void): DepositSend {
  return async <T,>(call: Parameters<DepositSend>[0], body: object = {}): Promise<DepositReply<T>> => {
    const r = call === 'catalog' ? await v2DepositCatalog<T>()
      : call === 'orders' ? await v2DepositOrders<T>()
        : call === 'rescan' ? await v2DepositRescan<T>(body)
          : await v2DepositIssue<T>('gateway' in body ? { ...body, from: 'v2' } : body);
    if (r.ok) return r;
    if (r.status === 401 && (call === 'issue' || call === 'rescan')) onGone();
    return { ok: false, error: r.message, status: r.status };
  };
}
