'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { LogoutOutlined } from '@/components/ui/icons';
import { playerLogout } from '@/lib/playerLogout';

// 移动端顶栏的退出按钮是 `hidden lg:inline-flex`(桌面独有),
// 所以「我的」必须自带退出入口,否则移动端无处登出。
// `variant="pc"`:电脑端原型账户总览最后那一行(说明文字 + 右侧红色描边按钮)。动作与手机那一支是同一个函数。
export function LogoutRow({ variant }: { variant?: 'pc' } = {}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function logout() {
    setBusy(true);
    await playerLogout();
    router.push('/');
    router.refresh();
  }

  if (variant === 'pc') {
    return (
      <div className="pc-ac-card pc-ac-logout">
        <span>退出后回到首页游客态</span>
        <button type="button" disabled={busy} onClick={logout} className="pc-ac-ghostbtn pc-ac-danger">
          {busy ? '退出中…' : '退出登录'}
        </button>
      </div>
    );
  }

  return (
    <button
      type="button"
      disabled={busy}
      onClick={logout}
      className="glass glass-hover flex w-full items-center justify-center gap-2 rounded-2xl px-4 py-3.5 text-sm font-bold"
      style={{ color: 'var(--au-down)' }}
    >
      <LogoutOutlined /> {busy ? '退出中…' : '退出登录'}
    </button>
  );
}
