'use client';
import { useEffect, useRef, useState } from 'react';
import { COMING_SOON_EVENT, isDesktopViewport, type ComingSoonPayload } from '@/components/aurora/MobileFeedback';

/**
 * 电脑端「正在接入」提示(原型 `#toast`:底部居中的一条,2.2 秒自动消失)。
 *
 * 手机仍是 `MobileFeedbackHosts` 那个说明弹窗,**一个像素不变**:两边监听同一个 `openComingSoon` 事件,
 * 在**事件到达那一刻**按屏宽各取一半(不是挂载时算一次 —— 窗口从窄拉宽后判定会过期)。
 * 渲染本身不按屏宽分岔:本组件只在电脑端收到过事件后才有 DOM,手机永远走不到。
 */
export function PcToastHost() {
  const [msg, setMsg] = useState<ComingSoonPayload | null>(null);
  const [show, setShow] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const onSoon = (e: Event) => {
      if (!isDesktopViewport()) return;
      setMsg((e as CustomEvent<ComingSoonPayload>).detail);
      setShow(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setShow(false), 2200);
    };
    window.addEventListener(COMING_SOON_EVENT, onSoon);
    return () => { window.removeEventListener(COMING_SOON_EVENT, onSoon); window.clearTimeout(timer.current); };
  }, []);

  if (!msg) return null;
  return (
    <div className="pc-toast hidden lg:flex" data-show={show} role="status" aria-live="polite">
      <i className="pc-ti" aria-hidden>i</i>
      <span><b>{msg.feature}</b> · 正在接入</span>
    </div>
  );
}
