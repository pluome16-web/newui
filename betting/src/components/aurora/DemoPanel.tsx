'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { CloseOutlined } from '@/components/ui/icons';
import { playerLogout } from '@/lib/playerLogout';
import { DEMO_HOME_COOKIE, type DemoSlot } from '@/lib/demoModeConfig';
import { isBettingPath } from './gameRoutes';
import { SkinControls } from './SkinPanel';

/**
 * 手机「演示」面板(PRD `docs/prd/2026-09-23-mobile-demo-panel.md`,原型右上角那颗「演示」)。
 *
 * ── 口径 ─────────────────────────────────────────────────────────────────
 * ① **只在租户开了演示模式时由 layout 渲染**(服务端判,关着的站点一个字都不下发);面板只在手机显示(`.nfgg-demo` 在 ≥1024 隐藏)。
 *    电脑端右侧控制台的「演示」直接进入演示 1,不打开面板。
 * ② 外观那一段就是 `SkinControls` —— 与换肤面板同一个组件、同一个真值(`<html data-*>`),不另写选项表。
 * ③ 登录态只有三颗:「演示 1 / 演示 2 / 未登录」(原型叫「登录 1 / 登录 2 · 开奖」,PO 2026-09-23 改名)。
 *    **修订一(PRD §11)**:两颗登的是**同一个**演示账号,区别在首页版式 —— 演示 1 = 余额卡版,演示 2 = 开奖版
 *    (余额窄条 + 六合彩开奖卡)。版式标记是演示登录接口写的 Cookie;「未登录」= 清掉它 + 共用的 `playerLogout()`(先断 AI 客服)。
 *    成功后**整页重载**而不是 `router.refresh()` —— 顶栏余额、铃铛、客服凭条都挂在会话上,局部刷新会留一半旧身份。
 * ④ 原型「本页场景」其余十几组(开奖阶段 / 数据态 / 厅数…)**不做**:那些在真实系统里是真数据的状态,伪造 = 在真站上造假(PRD §2)。
 * ⑤ 下注沉浸页不渲染浮钮(游戏画面是主舞台),与换肤把手同一条判据 `isBettingPath`。
 */
/** 手机面板与电脑端控制台共用同一个演示登录入口。成功后整页重载以刷新会话数据。 */
export async function enterDemoSlot(slot: DemoSlot): Promise<void> {
  const res = await fetch('/api/auth/demo-login', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slot }),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.ok) throw new Error(json?.error || '切换失败,请稍后再试');
  window.location.reload();
}

export function DemoPanel({ slots, currentSlot, loggedIn }: { slots: DemoSlot[]; currentSlot: DemoSlot | null; loggedIn: boolean }) {
  const pathname = usePathname() ?? '';
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);

  const close = useCallback(() => setOpen(false), []);
  useEffect(() => {
    if (!open) return;
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (panelRef.current?.contains(t) || btnRef.current?.contains(t)) return;
      close();
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => { window.removeEventListener('keydown', onKey); document.removeEventListener('pointerdown', onDown); };
  }, [open, close]);

  if (isBettingPath(pathname)) return null;

  async function asSlot(slot: DemoSlot) {
    setBusy(`s${slot}`); setErr(null);
    try {
      await enterDemoSlot(slot);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '切换失败,请稍后再试');
      setBusy(null);
    }
  }

  async function asGuest() {
    setBusy('out'); setErr(null);
    try {
      // 先清版式标记:否则下次登进演示号,首页会带着上次的开奖版出来,而面板高亮的是别的
      document.cookie = `${DEMO_HOME_COOKIE}=; Max-Age=0; path=/`;
      await playerLogout();
      window.location.reload();
    } catch {
      setErr('退出失败,请稍后再试');
      setBusy(null);
    }
  }

  const seg = (key: string, label: string, active: boolean, onClick: () => void) => (
    <button key={key} type="button" className="au-seg" data-outline={!active} data-active={active} aria-pressed={active}
      disabled={busy !== null} onClick={onClick}>
      {busy === key ? '切换中…' : label}
    </button>
  );

  const panelBody = (onClose: () => void) => (
    <>
      <div className="mb-2 flex items-center justify-between">
        <span className="text-base font-bold">外观</span>
        <button type="button" onClick={onClose} className="au-icon-btn" aria-label="关闭演示面板"><CloseOutlined /></button>
      </div>
      <p className="mb-3 text-xs" style={{ color: 'var(--au-sub)' }}>全站共用的四个维度,跟这一页的内容无关</p>
      <SkinControls />

      <div className="nfgg-demo-sep" />
      <span className="text-base font-bold">本页场景</span>
      <p className="mb-3 mt-1 text-xs" style={{ color: 'var(--au-sub)' }}>一键登录演示账号;演示 2 把首页换成六合彩开奖版式</p>
      <section className="mb-1">
        <h2 className="mb-1.5 text-sm font-semibold" style={{ color: 'var(--au-sub)' }}>登录态</h2>
        <div className="flex flex-wrap gap-1.5">
          {slots.map((s) => seg(`s${s}`, s === 2 ? '演示 2 · 开奖' : '演示 1', loggedIn && currentSlot === s, () => asSlot(s)))}
          {seg('out', '未登录', !loggedIn, asGuest)}
        </div>
        {loggedIn && currentSlot === null && (
          <p className="mt-2 text-xs" style={{ color: 'var(--au-sub)' }}>当前登录的不是演示账号;点上面任一颗会切换过去。</p>
        )}
        {err && <p className="mt-2 text-xs" role="alert" style={{ color: 'var(--au-down)' }}>{err}</p>}
      </section>
    </>
  );

  return (
    <>
      <div className="nfgg-demo">
        <button ref={btnRef} type="button" className="nfgg-demo-btn" aria-expanded={open} aria-controls="nfgg-demo-panel"
          onClick={() => setOpen((v) => !v)}>
          演示
        </button>
        {open && (
          <div id="nfgg-demo-panel" ref={panelRef} tabIndex={-1} role="dialog" aria-label="演示面板"
            className="glass-pop nfgg-demo-panel outline-none" style={{ color: 'var(--au-ink)' }}>
            {panelBody(close)}
          </div>
        )}
      </div>
    </>
  );
}
