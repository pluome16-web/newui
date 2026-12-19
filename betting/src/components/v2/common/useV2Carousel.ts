'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { carouselStep } from '@/lib/v2/carousel';

/**
 * 轮播(首页横幅用;设计稿 `bannerController`,`pc-h5.html` 演示脚本)。
 *
 * 只管「第几张、什么时候自动切」,不管长什么样:页面照设计稿模板写 `.promo-banner` / `.banner-dot` /
 * `.banner-play` 的结构,把这里返回的 `index` 与事件处理接上去。规则照设计稿:
 * · 5 秒自动切一张;系统设了「减少动态效果」默认不自动切(玩家仍可手动点播放);
 * · 鼠标悬停、键盘焦点在里面、手指按着、页面不可见、弹层 / 登录层开着时暂停;
 * · 左右方向键 / Home / End 切换;横向滑动超过宽度 8%(且至少 24px)切一张。
 * 首渲染 index = 0、不读浏览器值(水合安全);计时器只在 `useEffect` 里起。
 */
export function useV2Carousel(count: number, opts: { intervalMs?: number; blocked?: boolean } = {}) {
  const intervalMs = opts.intervalMs ?? 5000;
  const [index, setIndex] = useState(0);
  const [userPaused, setUserPaused] = useState<boolean | null>(null);
  const [reduced, setReduced] = useState(false);
  const [hold, setHold] = useState(false);
  const [hidden, setHidden] = useState(false);
  const point = useRef<{ id: number; x: number; y: number } | null>(null);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReduced(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    const vis = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', vis);
    return () => {
      mq.removeEventListener('change', sync);
      document.removeEventListener('visibilitychange', vis);
    };
  }, []);

  const paused = userPaused ?? reduced;
  const running = count > 1 && !paused && !hold && !hidden && !opts.blocked;

  useEffect(() => {
    if (!running) return;
    const t = setTimeout(() => setIndex((i) => carouselStep(i, count, 1)), intervalMs);
    return () => clearTimeout(t);
  }, [running, index, count, intervalMs]);

  const select = useCallback((i: number) => setIndex(carouselStep(i, count, 0)), [count]);
  const togglePause = useCallback(() => setUserPaused(!paused), [paused]);

  const onKeyDown = useCallback((e: KeyboardEvent) => {
    const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!dir && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    setIndex((i) => (dir ? carouselStep(i, count, dir) : e.key === 'Home' ? 0 : Math.max(0, count - 1)));
  }, [count]);

  const onPointerDown = useCallback((e: PointerEvent<HTMLElement>) => {
    if (!e.isPrimary || e.button !== 0) return;
    point.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
    setHold(true);
  }, []);
  const onPointerUp = useCallback((e: PointerEvent<HTMLElement>) => {
    const p = point.current;
    point.current = null;
    setHold(false);
    if (!p || p.id !== e.pointerId) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    const width = e.currentTarget.getBoundingClientRect().width;
    if (Math.abs(dx) > Math.max(24, width * 0.08) && Math.abs(dx) > 1.2 * Math.abs(dy)) {
      setIndex((i) => carouselStep(i, count, dx < 0 ? 1 : -1));
    }
  }, [count]);
  const onPointerCancel = useCallback(() => { point.current = null; setHold(false); }, []);
  const onPointerEnter = useCallback((e: PointerEvent) => { if (e.pointerType === 'mouse') setHold(true); }, []);
  const onPointerLeave = useCallback((e: PointerEvent) => { if (e.pointerType === 'mouse') setHold(false); }, []);

  return {
    index,
    paused,
    select,
    togglePause,
    /** 挂在横幅根元素上。 */
    rootProps: { onKeyDown, onPointerEnter, onPointerLeave, onFocus: () => setHold(true), onBlur: () => setHold(false) },
    /** 挂在可滑动的那一层(设计稿 `.banner-hit`)上。 */
    swipeProps: { onPointerDown, onPointerUp, onPointerCancel },
  };
}
