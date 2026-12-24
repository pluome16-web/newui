'use client';
import { useEffect } from 'react';
import { useSecurityFlow } from '@/components/account/useSecurityFlow';
import { createDepositFlow, depositFetch, type DepositSend } from './depositFlow';

/** 地址展示着、或订单待支付时,隔多久刷新一次。 */
export const DEPOSIT_POLL_MS = 5000;

const walletChanged = () => { window.dispatchEvent(new Event('wallet:changed')); };

/** 充值流程的 React 壳(v2-features T07):进页面取通道、找在途单,之后按间隔刷新。`send` 只在第一次渲染时读。 */
export function useDeposit(send: DepositSend = depositFetch) {
  const [s, flow] = useSecurityFlow((on) => createDepositFlow(send, on, walletChanged));

  useEffect(() => { void flow.load(); }, [flow]);
  // 首渲染不做这件事(会读到与服务端不一致的时间 / 状态);只在挂载时找一次,之后由建单 / 轮询驱动。
  useEffect(() => { void flow.resume(); }, [flow]);

  // 地址已展示 / 有法币订单时轮询:到账后余额与顶栏胶囊自动更新;待支付的单顺便刷新状态。
  useEffect(() => {
    if (!s.addr && !s.order) return;
    const id = setInterval(() => { void flow.poll(); }, DEPOSIT_POLL_MS);
    return () => clearInterval(id);
  }, [flow, s.addr, s.order]);

  return [s, flow] as const;
}
