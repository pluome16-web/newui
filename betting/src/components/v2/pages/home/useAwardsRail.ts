'use client';

import { useEffect } from 'react';
import type { RefObject } from 'react';

/**
 * 手机「近期获奖」横向自动滚动(设计稿演示脚本 `scrollController`,`pc-h5.html`)。
 *
 * 轨道里放两份同样的卡(第二份 `aria-hidden`),匀速往左滚,滚过一份的宽度就回卷,看起来是无缝循环。
 * 规则照设计稿:系统设了「减少动态效果」不滚;鼠标悬停、焦点在里面、手指按着、页面不可见、
 * 玩家点了暂停(`paused`)时停;松手 / 滚轮后 1.4 秒再接着滚。只在 `useEffect` 里动(水合安全)。
 * 宽屏的「近期获奖」(设计稿写「近期获胜」,X9 #11 统一)是设计稿的 CSS 动画(`.pc-moving`),不走这里。
 */
const SPEED = 0.052; // 设计稿:每毫秒 0.052 个(轨道自身坐标的)像素
const RESUME_MS = 1400;

export function useAwardsRail(railRef: RefObject<HTMLElement>, paused: boolean, count: number): void {
  useEffect(() => {
    const rail = railRef.current;
    if (!rail || paused || count === 0) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0;
    let last = 0;
    let pos = rail.scrollLeft;
    let hover = false;
    let focus = false;
    let down = false;
    let resumeAt = performance.now() + 320;
    const ac = new AbortController();
    const on = (t: EventTarget, ev: string, fn: (e: Event) => void) => t.addEventListener(ev, fn, { signal: ac.signal, passive: true });

    // 一圈 = 第一份第一张到第二份第一张的距离。屏幕上量的是渲染像素,换成轨道自己的坐标
    // (scrollLeft 用的那套;整页有 zoom 时两者不同)。
    const measure = () => {
      const track = rail.firstElementChild;
      const a = track?.children[0];
      const b = track?.children[count];
      const box = rail.getBoundingClientRect().width;
      if (!a || !b || box <= 0) return 0;
      return (b.getBoundingClientRect().left - a.getBoundingClientRect().left) * (rail.clientWidth / box);
    };
    const canRun = () => !document.hidden && !reduced.matches && !hover && !focus && !down;
    const stop = () => { if (frame) cancelAnimationFrame(frame); frame = 0; last = 0; pos = rail.scrollLeft; };
    const run = (now: number) => {
      frame = 0;
      if (!canRun()) { stop(); return; }
      const dt = last ? Math.min(now - last, 64) : 0;
      last = now;
      const cycle = measure();
      if (now >= resumeAt && cycle > 1) {
        pos += dt * SPEED;
        if (pos >= cycle) pos %= cycle;
        rail.scrollLeft = pos;
      } else pos = rail.scrollLeft;
      frame = requestAnimationFrame(run);
    };
    const sync = () => {
      if (!canRun()) { stop(); return; }
      if (!frame) { last = 0; pos = rail.scrollLeft; frame = requestAnimationFrame(run); }
    };
    on(rail, 'pointerenter', (e) => { if ((e as PointerEvent).pointerType === 'mouse') { hover = true; sync(); } });
    on(rail, 'pointerleave', (e) => { if ((e as PointerEvent).pointerType === 'mouse') { hover = false; sync(); } });
    on(rail, 'focusin', () => { focus = true; sync(); });
    on(rail, 'focusout', (e) => { focus = rail.contains((e as FocusEvent).relatedTarget as Node | null); sync(); });
    on(rail, 'pointerdown', () => { down = true; sync(); });
    const release = () => { if (!down) return; down = false; resumeAt = performance.now() + RESUME_MS; sync(); };
    on(document, 'pointerup', release);
    on(document, 'pointercancel', release);
    on(rail, 'wheel', () => { resumeAt = performance.now() + RESUME_MS; pos = rail.scrollLeft; });
    on(document, 'visibilitychange', sync);
    on(reduced, 'change', () => { if (reduced.matches) rail.scrollLeft = 0; sync(); });
    sync();
    return () => { ac.abort(); stop(); };
  }, [railRef, paused, count]);
}
