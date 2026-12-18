'use client';
import { useEffect, useState } from 'react';
import { isMuted, setMuted, sfx } from '@/lib/sound';
import { SoundOutlined } from '@/components/ui/icons';

export function SoundToggle() {
  const [muted, setM] = useState(false);

  useEffect(() => setM(isMuted()), []);

  return (
    <button
      aria-label={muted ? '开启音效' : '关闭音效'}
      title={muted ? '开启音效' : '关闭音效'}
      className="au-icon-btn"
      onClick={() => {
        const next = !muted;
        setMuted(next);
        setM(next);
        if (!next) sfx.click();
      }}
    >
      <SoundOutlined style={{ opacity: muted ? 0.5 : 1 }} />
    </button>
  );
}
