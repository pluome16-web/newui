import { V2_NETWORK_ERROR, v2Profile, v2Wallet, v2WithdrawCatalog, v2WithdrawSubmit } from '@/lib/v2/api';
import type { WithdrawReply, WithdrawSend } from '@/components/wallet/withdrawFlow';

/**
 * 新版给提现流程用的请求。提交时两件事要分清:
 * · **没拿到答复**(断网、响应不是 JSON、形状不对)→ 抛出:钱可能已经冻结,不能说成「失败了」;
 * · 401 有两种意思:「支付密码错误」与没登录 —— 再问一次资料接口,它也 401 才算会话没了,`onGone`(去登录页)。
 */
export function v2WithdrawSend(onGone: () => void): WithdrawSend {
  return async <T,>(call: Parameters<WithdrawSend>[0], body: object = {}): Promise<WithdrawReply<T>> => {
    const r = call === 'balance' ? await v2Wallet() : call === 'catalog' ? await v2WithdrawCatalog<T>() : await v2WithdrawSubmit<T>(body);
    if (r.ok) return r as WithdrawReply<T>;
    if (call === 'submit') {
      if (r.message === V2_NETWORK_ERROR) throw new Error('没有收到提交结果');
      if (r.status === 401) {
        const me = await v2Profile();
        if (!me.ok && me.status === 401) onGone();
      }
    }
    return { ok: false, error: r.message, status: r.status };
  };
}
