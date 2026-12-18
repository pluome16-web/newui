'use client';
import { openAuth } from '@/components/AuthModal';

// 未登录时的「登录 / 注册」按钮对。唤起全局弹窗,不跳页。
// 供服务端组件(TopBar、首页转化区)使用。
export function AuthButtons({ size = 'md' }: { size?: 'sm' | 'md' }) {
  const sm = size === 'sm' ? ' au-btn-sm' : '';
  return (
    <>
      <button type="button" onClick={() => openAuth('login')} className={`au-ghost${sm}`}>登录</button>
      <button type="button" onClick={() => openAuth('register')} className={`au-btn${sm}`}>注册</button>
    </>
  );
}

// 单个登录 CTA(未登录占位卡用),文案可定制。
export function LoginButton({ label = '登录', className = 'au-btn' }: { label?: string; className?: string }) {
  return <button type="button" onClick={() => openAuth('login')} className={className}>{label}</button>;
}

// 首页转化区:注册在前(主 CTA)、登录在后。
export function AuthCta() {
  return (
    <>
      <button type="button" onClick={() => openAuth('register')} className="au-btn">创建账户</button>
      <button type="button" onClick={() => openAuth('login')} className="au-ghost">登录</button>
    </>
  );
}

// 手机顶栏未登录那一颗(NFGG 2026-09-21,设计稿 `btn-login`):一个渐变胶囊,
// 点开登录弹窗(弹窗里自己可以切到注册)。桌面仍是「登录 / 注册」两颗,不受影响。
export function MobileAuthButton() {
  return (
    <button
      type="button"
      onClick={() => openAuth('login')}
      className="au-btn nfgg-login-btn"
    >
      登录 / 注册
    </button>
  );
}
