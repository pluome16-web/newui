'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { BellOutlined } from '@/components/ui/icons';

// Top-bar bell with an unread 站内信 badge. Links to /notifications.
export function NotificationBell() {
  const [unread, setUnread] = useState(0);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/notifications', { cache: 'no-store' });
      const json = await res.json();
      if (json.ok) setUnread(json.data.unread as number);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    refresh();
    const onFocus = () => refresh();
    const onChanged = () => refresh();
    window.addEventListener('focus', onFocus);
    window.addEventListener('notifications:changed', onChanged);
    const id = setInterval(refresh, 60000);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('notifications:changed', onChanged);
      clearInterval(id);
    };
  }, [refresh]);

  return (
    <Link
      href="/notifications"
      className="au-icon-btn"
      title="消息"
    >
      <BellOutlined />
      {unread > 0 && (
        <span
          className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold text-white"
          style={{ background: 'var(--au-down)' }}
        >
          {unread > 99 ? '99+' : unread}
        </span>
      )}
    </Link>
  );
}
