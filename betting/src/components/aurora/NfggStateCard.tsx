'use client';

import { CheckCircleOutlined, CloseCircleOutlined, InfoCircleOutlined } from '@/components/ui/icons';

type Tone = 'info' | 'error' | 'success';

const ICONS = {
  info: InfoCircleOutlined,
  error: CloseCircleOutlined,
  success: CheckCircleOutlined,
} as const;

const TONES: Record<Tone, string> = {
  info: 'var(--au-tag)',
  error: 'var(--au-down)',
  success: 'var(--au-up)',
};

/** NFGG 手机页共用的空态 / 关闭态 / 失败态。正文和动作由业务页提供，视觉只留一份。 */
export function NfggStateCard({
  title,
  description,
  tone = 'info',
  actionLabel,
  onAction,
  compact = false,
  className = '',
}: {
  title: string;
  description: string;
  tone?: Tone;
  actionLabel?: string;
  onAction?: () => void;
  compact?: boolean;
  className?: string;
}) {
  const Icon = ICONS[tone];
  const color = TONES[tone];

  return (
    <div className={`nfgg-state-card glass flex items-start gap-3 rounded-2xl p-4 ${compact ? 'nfgg-state-card-compact' : ''} ${className}`.trim()} data-tone={tone}>
      <span className="nfgg-state-card-icon flex h-9 w-9 shrink-0 items-center justify-center rounded-xl" style={{ color, background: `color-mix(in srgb, ${color} 12%, transparent)` }} aria-hidden><Icon /></span>
      <div className="min-w-0 flex-1">
        <b className="block text-sm">{title}</b>
        <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--au-sub)' }}>{description}</p>
      </div>
      {actionLabel && onAction && (
        <button type="button" className="au-ghost au-btn-sm shrink-0" onClick={onAction}>{actionLabel}</button>
      )}
    </div>
  );
}
