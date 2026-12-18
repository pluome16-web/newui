'use client';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ReactNode } from 'react';

// Accessible modal: closes on backdrop click, Escape, or the X. Portaled to
// <body> so the overlay always covers the viewport regardless of ancestor
// transform/overflow/stacking. `sheet` docks it to the bottom as a slide-up
// bottom sheet on mobile (native feel), staying a centered dialog on ≥sm.
export function Modal({ open, onClose, title, children, maxWidth = 'max-w-lg', sheet = false, centered = false, hideHeader = false, panelClass }: {
  open: boolean; onClose: () => void; title: string; children: ReactNode; maxWidth?: string; sheet?: boolean;
  /** 追加在面板上的类(电脑端换皮用,如登录弹窗的 `pc-auth-card`,样式全在 ≥1024 的 `src/styles/pc/*.css` 里)。不传 = 与原来逐字节相同。 */
  panelClass?: string;
  /** 手机也居中；用于原型明确是小对话框、而不是底部抽屉的短动作。 */
  centered?: boolean;
  /** 内容自己提供带语义图标的标题栏时隐藏通用标题，dialog 仍使用 `title` 作无障碍名称。 */
  hideHeader?: boolean;
}) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [open, onClose]);

  if (!open || !mounted) return null;

  const overlayCls = centered
    ? 'fixed inset-0 z-[100] flex items-center justify-center overflow-y-auto p-4'
    : sheet
    ? 'fixed inset-0 z-[100] flex items-end justify-center overflow-y-auto sm:items-center sm:p-4'
    : 'fixed inset-0 z-[100] flex items-start justify-center overflow-y-auto p-4 sm:items-center';
  const panelCls = centered
    ? `glass w-full ${maxWidth} max-h-[92vh] overflow-y-auto rounded-3xl p-4 animate-slide-up`
    : sheet
    ? `glass w-full ${maxWidth} max-h-[92vh] overflow-y-auto rounded-t-3xl p-5 pb-8 animate-slide-up sm:my-8 sm:rounded-3xl sm:pb-5`
    : `glass w-full ${maxWidth} my-8 rounded-3xl p-5 animate-slide-up`;

  return createPortal(
    <div
      className={overlayCls}
      style={{ background: 'rgba(3,6,12,.7)', backdropFilter: 'blur(4px)' }}
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div
        className={panelClass ? `${panelCls} ${panelClass}` : panelCls}
        // 弹窗浮在暗色遮罩之上:用按昼夜切换的实色面板(而非半透明玻璃),
        // 否则昼间半透明白 + 模糊会采样到暗遮罩,面板变灰、像没适配昼间。
        style={{ color: 'var(--au-ink)', background: 'var(--au-glass-solid)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 移动端底部抽屉抓手 */}
        {sheet && <div aria-hidden className="mx-auto mb-3 h-1 w-10 rounded-full sm:hidden" style={{ background: 'var(--au-hair)' }} />}
        {!hideHeader && <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-extrabold">{title}</h2>
          <button onClick={onClose} aria-label="关闭" className="au-icon-btn !h-8 !w-8 text-sm">✕</button>
        </div>}
        {children}
      </div>
    </div>,
    document.body,
  );
}
