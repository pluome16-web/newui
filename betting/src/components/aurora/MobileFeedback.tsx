'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  InfoCircleOutlined,
} from '@/components/ui/icons';

export type MobileToastTone = 'success' | 'warning' | 'error' | 'neutral';

interface ToastPayload {
  id: number;
  tone: MobileToastTone;
  title: string;
  message?: string;
  durationMs?: number;
}

export interface ComingSoonPayload {
  feature: string;
  description?: string;
  alternativeLabel?: string;
  alternativeHref?: string;
}

const TOAST_EVENT = 'mobile:toast';
export const COMING_SOON_EVENT = 'mobile:coming-soon';

/**
 * 电脑端(≥1024px)吗 —— **只在事件到达那一刻调用**,不用于渲染分岔(见 `PcToastHost`)。
 * 「正在接入」在电脑端由原型那条底部提示承接(PRD 2026-09-23-pc-nfgg-desktop),手机仍是下面这个说明弹窗。
 */
export function isDesktopViewport(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches;
}
let noticeId = 0;

export function showMobileToast(input: Omit<ToastPayload, 'id'>): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(TOAST_EVENT, {
    detail: { ...input, id: ++noticeId } satisfies ToastPayload,
  }));
}

export function openComingSoon(input: ComingSoonPayload | string): void {
  if (typeof window === 'undefined') return;
  const detail: ComingSoonPayload = typeof input === 'string' ? { feature: input } : input;
  window.dispatchEvent(new CustomEvent(COMING_SOON_EVENT, { detail }));
}

function ToastIcon({ tone }: { tone: MobileToastTone }) {
  if (tone === 'success') return <CheckCircleOutlined />;
  if (tone === 'error') return <CloseCircleOutlined />;
  return <InfoCircleOutlined />;
}

export function MobileFeedbackHosts() {
  const [toast, setToast] = useState<ToastPayload | null>(null);
  const [comingSoon, setComingSoon] = useState<ComingSoonPayload | null>(null);

  useEffect(() => {
    const onToast = (event: Event) => setToast((event as CustomEvent<ToastPayload>).detail);
    const onComingSoon = (event: Event) => {
      // 电脑端交给 `PcToastHost`(原型的底部提示);弹窗不开 —— 开了也看不见的话 body 会被锁住滚动
      if (isDesktopViewport()) return;
      setComingSoon((event as CustomEvent<ComingSoonPayload>).detail);
    };
    window.addEventListener(TOAST_EVENT, onToast);
    window.addEventListener(COMING_SOON_EVENT, onComingSoon);
    return () => {
      window.removeEventListener(TOAST_EVENT, onToast);
      window.removeEventListener(COMING_SOON_EVENT, onComingSoon);
    };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const defaultDuration = toast.tone === 'error' ? 6000 : 3600;
    const timer = window.setTimeout(() => setToast(null), toast.durationMs ?? defaultDuration);
    return () => window.clearTimeout(timer);
  }, [toast]);

  return (
    <>
      {toast && (
        <button
          type="button"
          className="nfgg-mobile-toast lg:hidden"
          data-tone={toast.tone}
          onClick={() => setToast(null)}
          role={toast.tone === 'error' ? 'alert' : 'status'}
          aria-label="关闭提示"
        >
          <span className="nfgg-mobile-toast-icon"><ToastIcon tone={toast.tone} /></span>
          <span className="min-w-0 text-left">
            <b className="block text-[13px] leading-tight">{toast.title}</b>
            {toast.message && <span className="mt-1 block text-[11px] leading-relaxed opacity-75">{toast.message}</span>}
          </span>
        </button>
      )}

      <Modal
        open={!!comingSoon}
        onClose={() => setComingSoon(null)}
        title={`${comingSoon?.feature ?? '该功能'}正在接入`}
        sheet
        maxWidth="max-w-sm"
      >
        <div className="space-y-4">
          <div className="flex gap-3 rounded-2xl p-3.5" style={{ background: 'var(--au-chip)' }}>
            <span className="nfgg-coming-soon-icon" aria-hidden><InfoCircleOutlined /></span>
            <p className="text-[13px] leading-relaxed" style={{ color: 'var(--au-sub)' }}>
              {comingSoon?.description ?? '我们正在完成最后的接入准备，开放后会第一时间在这里提供。'}
            </p>
          </div>
          <div className="flex gap-2">
            {comingSoon?.alternativeHref && comingSoon.alternativeLabel && (
              <Link
                href={comingSoon.alternativeHref}
                onClick={() => setComingSoon(null)}
                className="au-ghost flex-1"
              >
                {comingSoon.alternativeLabel}
              </Link>
            )}
            <button type="button" className="au-btn flex-1" onClick={() => setComingSoon(null)}>
              我知道了
            </button>
          </div>
        </div>
      </Modal>
    </>
  );
}
