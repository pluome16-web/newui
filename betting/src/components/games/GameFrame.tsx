'use client';
import { useEffect, useState } from 'react';
import { nextFrameState } from './gameFrameSpec';
import { NfggShrinkOutlined } from '@/components/ui/icons';
import { exitGameFullscreen, isGameFullscreen, onGameFullscreenChange } from './gameFullscreen';

// 三方游戏画面。**存在的唯一理由是把 `src` 冻住** —— 判定见 `gameFrameSpec.ts`。
//
// 为什么必须是客户端组件:要冻住的东西是「第一次拿到的那个地址」,而这件事只有在
// 一个**跨重渲存活**的地方才记得住;服务端组件每次重渲都是从零算起。
//
// referrerPolicy 不许去掉(判据随 iframe 一起从启动页搬来的):各租户有各自的品牌域名,
// 不设它的话游戏方从 Referer 头就能数出平台下有几个品牌、各占多少流量 ——
// 而商业前提是「游戏方只知道平台」。
export function GameFrame({ code, src, title, demo = false, vendor }: { code: string; src: string; title: string; demo?: boolean; vendor?: string | null }) {
  const [frame, setFrame] = useState<{ code: string; src: string }>({ code, src });
  const [fullscreen, setFullscreen] = useState(false);
  // 电脑端舞台的「加载中」遮罩(原型 `.stage .mask.loading`):iframe 触发 onLoad 之前盖着,纯展示,不影响画面本身。
  const [loaded, setLoaded] = useState(false);
  // 渲染期同步纠正 state(React 官方的「props 变了要重置 state」写法):放进 useEffect 的话
  // 会先用旧地址画一帧,换游戏时玩家会看到上一款游戏闪一下。
  const next = nextFrameState(frame, { code, src });
  if (next !== frame) { setFrame(next); if (next.src !== frame.src) setLoaded(false); }
  // 兜底:iframe 若在水合之前就已加载完(缓存命中 / 页面很快),React 收不到那次 onLoad,遮罩会一直盖着 ——
  // 所以最多盖 8 秒就收起(只影响这层展示,不影响画面本身)。
  useEffect(() => {
    if (loaded) return;
    const t = setTimeout(() => setLoaded(true), 8000);
    return () => clearTimeout(t);
  }, [loaded, next.src]);

  // 「此刻是不是全屏」走单源(2026-09-23):原来只看 `document.fullscreenElement`,
  // 而 iOS 走的是伪全屏(没有这个 document 状态)—— 退出按钮不会出现,玩家进去就出不来了。
  // 三个来源都要听(标准事件 / webkit 前缀事件 / 伪全屏自己发的),少听一个就会漏。
  useEffect(() => {
    const sync = () => setFullscreen(isGameFullscreen('game-stage'));
    const off = onGameFullscreenChange(sync);
    sync(); // 挂载时先对一次:重渲染发生在全屏期间时,不对这一次「退出全屏」就不画
    return off;
  }, []);

  return (
    <>
      <iframe
        src={next.src}
        title={title}
        // 画面用 flex 吃满外框,而不是 `h-full` —— 百分比高度要靠父级高度"确定"才成立,
        // 而**全屏时**这个外框由浏览器接管(fixed + 100%),两种状态下 flex 都稳。
        className="min-h-0 w-full flex-1 bg-black"
        allow="autoplay; fullscreen"
        referrerPolicy="no-referrer"
        onLoad={() => setLoaded(true)}
      />
      {!loaded && (
        <div className="pc-mask hidden lg:flex" role="status" aria-live="polite">
          <div className="pc-spin" aria-hidden />
          <h3>{vendor ? `正在连接 ${vendor}` : '正在加载游戏'}</h3>
          <p>游戏会话已建立,正在加载画面</p>
          <div className="pc-steps"><span className="ok">✓ 校验钱包</span><span className="ok">✓ 申请会话</span><span><b>● 加载游戏</b></span></div>
        </div>
      )}
      {demo && (
        <div className="nfgg-provider-demo-watermark">试玩通道 · 本局不使用真实余额，下注与派彩不会记入账户</div>
      )}
      {fullscreen && (
        <button type="button" className="nfgg-provider-fullscreen-exit" onClick={() => void exitGameFullscreen('game-stage')}>
          <NfggShrinkOutlined />退出全屏
        </button>
      )}
    </>
  );
}
