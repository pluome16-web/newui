'use client';
import { useRouter } from 'next/navigation';
import { useRef } from 'react';
import type { DragEventHandler, MouseEventHandler, PointerEventHandler } from 'react';

// 横向滚动容器会在轻微位移或滚动惯性期间吞掉链接的合成 click。
// 触摸端用 pointerup 补导航，同时保留足够位移给正常横滑；鼠标与键盘仍走原生 Link。
export const TOUCH_NAV_SLOP_PX = 8;

export function useTouchSafeNavigation(href: string) {
  const router = useRouter();
  const touch = useRef<{ pointerId: number; x: number; y: number; moved: boolean } | null>(null);
  const navigatedAt = useRef(0);

  const onDragStart: DragEventHandler<HTMLAnchorElement> = (event) => event.preventDefault();
  const onPointerDown: PointerEventHandler<HTMLAnchorElement> = (event) => {
    if (event.pointerType === 'mouse' || !event.isPrimary) return;
    touch.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
  };
  const onPointerMove: PointerEventHandler<HTMLAnchorElement> = (event) => {
    const start = touch.current;
    if (!start || start.pointerId !== event.pointerId || start.moved) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (dx * dx + dy * dy > TOUCH_NAV_SLOP_PX * TOUCH_NAV_SLOP_PX) start.moved = true;
  };
  const onPointerCancel: PointerEventHandler<HTMLAnchorElement> = () => { touch.current = null; };
  const onPointerUp: PointerEventHandler<HTMLAnchorElement> = (event) => {
    const start = touch.current;
    touch.current = null;
    if (!start || start.pointerId !== event.pointerId || start.moved) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (dx * dx + dy * dy > TOUCH_NAV_SLOP_PX * TOUCH_NAV_SLOP_PX) return;
    event.preventDefault();
    navigatedAt.current = Date.now();
    router.push(href);
  };
  const onClick: MouseEventHandler<HTMLAnchorElement> = (event) => {
    if (Date.now() - navigatedAt.current < 800) event.preventDefault();
  };

  return { draggable: false, onDragStart, onPointerDown, onPointerMove, onPointerCancel, onPointerUp, onClick };
}
