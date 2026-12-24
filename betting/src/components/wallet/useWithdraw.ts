'use client';
import { useEffect } from 'react';
import { useSecurityFlow } from '@/components/account/useSecurityFlow';
import { createWithdrawFlow, withdrawFetch, type WithdrawSend } from './withdrawFlow';

const walletChanged = () => { window.dispatchEvent(new Event('wallet:changed')); };

/** 提现流程的 React 壳(v2-features T08):挂载后备好幂等钥匙、取余额与规则;卸载即清空。`send` 只在第一次渲染时读。 */
export function useWithdraw(send: WithdrawSend = withdrawFetch) {
  const [s, flow] = useSecurityFlow((on) => createWithdrawFlow(send, on, walletChanged));
  // 钥匙**只能在 effect 里备**:首渲染取随机值,服务端与浏览器必然不同 = 水合失败。
  useEffect(() => { flow.arm(); void flow.load(); }, [flow]);
  return [s, flow] as const;
}
