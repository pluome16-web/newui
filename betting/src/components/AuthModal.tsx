'use client';
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Modal } from '@/components/ui/Modal';
import { AuthForm } from '@/components/AuthForm';

type Mode = 'login' | 'register';

// 从任何地方唤起登录/注册弹窗,不跳页:直接派发事件。
// AuthModal 在 layout 里只挂一次,全局处理。
export function openAuth(mode: Mode) {
  window.dispatchEvent(new CustomEvent('auth:open', { detail: mode }));
}

export function AuthModal({ supportEnabled, brandName, logoMark }: {
  supportEnabled?: boolean;
  /** 电脑端弹窗顶部的品牌行(原型 `.auth-brand`);手机不显示 */
  brandName?: string;
  logoMark?: string | null;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode | null>(null);

  useEffect(() => {
    const onOpen = (e: Event) => {
      const m = (e as CustomEvent).detail;
      if (m === 'login' || m === 'register') setMode(m);
    };
    window.addEventListener('auth:open', onOpen);

    // 深链兜底:/login、/register?ref=CODE 在服务端被重定向到 /?auth=xxx(&ref=),
    // 这样 7 处受保护页的 redirect('/login')、书签、对外邀请链接都仍然有效。
    const q = new URLSearchParams(window.location.search).get('auth');
    if (q === 'login' || q === 'register') setMode(q);

    return () => window.removeEventListener('auth:open', onOpen);
  }, []);

  // 关闭时清掉 ?auth=/?ref=,否则刷新会又弹出来、地址栏也脏。
  const clearQuery = useCallback(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('auth')) return;
    url.searchParams.delete('auth');
    url.searchParams.delete('ref');
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  }, []);

  function close() {
    setMode(null);
    clearQuery();
  }

  // 登录/注册成功 → 关弹窗,回首页大厅(会话已种 Cookie,refresh 让服务端组件重取登录态)。
  function onSuccess() {
    setMode(null);
    clearQuery();
    router.push('/');
    router.refresh();
    // **`router.refresh()` 只重渲染服务端组件,不会重挂载客户端组件** —— 登录前就已挂载的
    // 那些组件(签到条/余额胶囊/侧栏钱包/奖金面板)在未登录时已经取过一次数据、拿到空结果,
    // 之后不会自己再取。表现就是「刚注册完首页没有签到条,刷新一下才有」。
    // 这些组件本就都监听 `wallet:changed`(= 重取账户维度数据),登录显然属于这一类,
    // 所以复用同一个事件而不是新造一个只有一处消费的 —— 新事件多一个漂移源。
    window.dispatchEvent(new CustomEvent('wallet:changed'));
  }

  if (!mode) return null;

  return (
    // `pc-auth-card`:电脑端照原型 `.auth-card` 换皮(420 宽卡片 · 品牌行 · 滑块分段 · 字段样式),全部写在 ≥1024 的 shell.css 里;手机不受影响
    <Modal open onClose={close} title={mode === 'login' ? '登录' : '注册'} sheet maxWidth="max-w-md" panelClass="pc-auth-card">
      <AuthForm mode={mode} onModeChange={setMode} onSuccess={onSuccess} supportEnabled={supportEnabled} brandName={brandName} logoMark={logoMark} />
    </Modal>
  );
}
