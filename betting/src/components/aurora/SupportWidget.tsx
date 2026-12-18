'use client';
import { useEffect } from 'react';

/**
 * AI 客服 widget 的接线(PRD 2026-08-10 §3.2)。
 *
 * 只有租户配齐并启用时,`layout.tsx` 才会渲染它 —— **未开通时一个字都不输出**,
 * 不输出空 script、不输出注释。所以这个组件里不需要再判一次「有没有开通」。
 *
 * 做两件事:
 *  ① 放好**占位队列**,再挂 loader。widget 的 script 是 async 的,我们的
 *     `identify` 调用几乎一定跑在它到位之前;没有这个垫片,那次调用直接丢掉,
 *     表现是**客服认不出玩家**而页面一切正常。
 *  ② 已登录就去换一张一次性凭条交给它;未登录什么都不做(匿名访客照样能聊)。
 *
 * 登出不在这里 —— 它在 `lib/playerLogout.ts`,三个退出入口共用那一份。
 */
export function SupportWidget({ origin, slug, authed }: { origin: string; slug: string; authed: boolean }) {
  useEffect(() => {
    const w = window as unknown as { AiSupport?: Record<string, unknown> & { q?: unknown[] } };

    // ① 占位队列 —— 必须在 loader 之前就位。
    if (!w.AiSupport) w.AiSupport = { q: [] };
    const api = w.AiSupport;
    if (!Array.isArray(api.q)) api.q = [];
    for (const m of ['identify', 'logout', 'open', 'close']) {
      if (typeof api[m] !== 'function') {
        api[m] = (...args: unknown[]) => { (api.q as unknown[]).push([m, args]); };
      }
    }

    // loader:同一个页面只挂一次(路由切换时组件会重挂,重复插 script
    // 会让悬浮球出现两个)。
    const SCRIPT_ID = 'ai-support-widget';
    if (!document.getElementById(SCRIPT_ID)) {
      const s = document.createElement('script');
      s.id = SCRIPT_ID;
      s.src = `${origin}/widget.js`;
      s.async = true;
      s.dataset.tenant = slug;
      document.body.appendChild(s);
    }

    if (!authed) return;

    // ② 换凭条。**每次进页现取**:凭条一次性、5 分钟过期,没有缓存的余地。
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch('/api/account/support-token', { method: 'POST' });
        if (!r.ok) return; // 401(掉登录)/ 404(未开通)都当匿名处理,不打扰玩家
        const j = await r.json();
        if (cancelled || !j?.ok || !j?.data?.token) return;
        (w.AiSupport as { identify?: (t: string) => void }).identify?.(j.data.token);
      } catch {
        // 客服认不出人不是故障,玩家仍然可以匿名提问 —— 不弹任何错误。
      }
    })();
    return () => { cancelled = true; };
  }, [origin, slug, authed]);

  return null;
}
