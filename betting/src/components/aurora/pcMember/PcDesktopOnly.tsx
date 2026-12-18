'use client';
import { useEffect, useState } from 'react';

// **只在电脑端(≥1024px)挂载** children(PRD 2026-09-23-pc-nfgg-desktop §3.2-5)。
//
// 用在「电脑端要多挂一个会自己取数的组件」的地方 —— 钱包页两栏并排时,另一栏的表单一挂上就会 GET
// 自己的数据(充值:网络清单 / 在途订单;提现:余额 / 出款规则)。只用 `hidden lg:block` 藏起来的话,
// 手机上它照样挂载、照样发请求,只是看不见。这里按屏宽**决定挂不挂**,手机 DOM 一个节点都不多。
//
// 首渲染一律不挂(服务端不知道屏宽):服务端与浏览器首帧都是「无」,水合一致;挂载后再按 matchMedia 补上。
// 断点与全站 `lg:` 同源(1024px),窗口在两侧来回拉时跟着挂 / 卸。
export function PcDesktopOnly({ children }: { children: React.ReactNode }) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const sync = () => setOn(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);
  return on ? <>{children}</> : null;
}
