'use client';
import { CheckCircleOutlined, CloseCircleOutlined, InfoCircleOutlined } from './icons';

type Variant = 'success' | 'error' | 'info';

const STYLES: Record<Variant, { bg: string; border: string; color: string; Icon: React.ComponentType }> = {
  success: { bg: 'rgba(61,220,132,.10)', border: 'rgba(61,220,132,.35)', color: '#7CEBAC', Icon: CheckCircleOutlined },
  error: { bg: 'rgba(255,77,94,.10)', border: 'rgba(255,77,94,.35)', color: '#FF99A3', Icon: CloseCircleOutlined },
  info: { bg: 'rgba(91,157,255,.10)', border: 'rgba(91,157,255,.35)', color: '#A9C8FF', Icon: InfoCircleOutlined },
};

// Inline status message. Pass an explicit variant, or a string that may start
// with the legacy ✅ / ❌ markers (auto-detected) so existing callers upgrade
// for free.
export function Alert({ msg, variant }: { msg: string | null; variant?: Variant }) {
  if (!msg) return null;
  let v: Variant = variant ?? 'info';
  let text = msg;
  if (!variant) {
    if (msg.startsWith('✅')) { v = 'success'; text = msg.slice(1).trim(); }
    else if (msg.startsWith('❌')) { v = 'error'; text = msg.slice(1).trim(); }
  }
  const s = STYLES[v];
  return (
    <div
      className="flex items-start gap-2 rounded-[8px] px-3 py-2 text-sm"
      style={{ background: s.bg, border: `1px solid ${s.border}`, color: s.color }}
    >
      <span className="mt-0.5 shrink-0"><s.Icon /></span>
      <span className="min-w-0">{text}</span>
    </div>
  );
}
