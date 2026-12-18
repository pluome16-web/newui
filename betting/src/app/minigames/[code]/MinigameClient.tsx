'use client';
import dynamic from 'next/dynamic';
import type { MinigameCode } from '@/components/minigames/api';

// 两款游戏**只在浏览器里渲染**(`ssr:false`):原设计首渲染就读 localStorage(静音)、
// matchMedia(减少动效),猜单双还要 WebGL 与音频 —— 服务端渲染必然水合失败
// (PRD `2026-09-19-minigames-wheel-chohan` §3.4)。
function Loading() {
  return <div className="au-skel h-[70vh] w-full rounded-2xl" aria-label="加载中" />;
}

const LuckyWheel = dynamic(() => import('@/components/minigames/luckywheel/LuckyWheel'), { ssr: false, loading: Loading });
const ChoHan = dynamic(() => import('@/components/minigames/chohan/ChoHan'), { ssr: false, loading: Loading });

export function MinigameClient({ code }: { code: MinigameCode }) {
  return code === 'luckywheel' ? <LuckyWheel /> : <ChoHan />;
}
