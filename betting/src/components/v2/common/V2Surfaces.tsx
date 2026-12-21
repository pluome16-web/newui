'use client';

import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { Dispatch, ReactNode, SetStateAction } from 'react';
import { createPortal } from 'react-dom';
import { usePathname, useRouter } from 'next/navigation';
import { v2ActionTarget } from '@/lib/v2/actions';
import { copyText } from '@/components/ui/clipboard';
import { v2CanGoBack, v2GuestDepositHref, v2Share, v2ShellAction } from './shellActions';

/**
 * /v2 的公共交互件(T02;D-660:只由 T02 写,页面单要改就停下回报)。
 *
 * 设计稿 `#app` 里的三层浮层 —— 弹层 `#panel`、提示条 `#toast`、登录层 `#auth-layer` —— 由本 Provider
 * 渲染并管理,页面只通过 `useV2Surfaces()` 调用,不自己写弹窗。浮层内容一律 `createPortal` 进这几个元素
 * (它们在 `.w2` 根之内,作用域样式才生效;画在 `#stage` 里会被 `zoom` 缩放、被滚动裁掉)。
 *
 * `data-action` 的接法:设计稿模板转 TSX 时 `data-action` 原样保留,本 Provider 在 `#app` 上做**委托监听**
 * (点击 + 非 button 元素的 Enter / 空格),按顺序分派:
 *   ① 「暂未开放」(`@/lib/v2/actions` → `comingSoon.ts` 唯一映射表)—— 页面不许覆盖;
 *   ①′ 分享 `share`(T09b #21,`./shellActions` 的 `v2Share`)—— 外壳一处接,侧栏与「我的」页共用,页面不许覆盖;
 *   ② 页面用 `useV2Action` 注册的私有动作;
 *   ②′ 没有页面接的 `search`(T09b #15)→ 进大厅并自动打开搜索面板(大厅注册了就由大厅就地开);
 *   ③ 公共导航(首页 / 大厅 / 优惠 / 登录 / 注册 / 个人中心,未登录去个人中心 → `/v2/login?next=`);
 *   ④ `panel-close` 关弹层。其余不认识的动作什么都不做。
 *
 * 另记站内前进步数(T09b #19):页头「‹」用 `canGoBack()` 判「退回上一页」还是「回首页」(口径在 `v2CanGoBack`)。
 *
 * X9(D-706):
 *   ⓪ 访客点充值(#20)排在最前:与「我的」同口径,直接去 `/v2/login?next=<当前页>`(`v2GuestDepositHref`),不再弹「请先登录」;
 *   · 「隐藏余额」(#27)的状态只在这里一份(`balanceHidden`):眼睛在「我的」页切它,同屏每一处金额(宽屏顶栏余额、钱包余额、
 *     实际盈亏、首页用户卡余额)都读它、经 `v2MaskMoney` 显示。不落 localStorage —— 刷新即恢复显示(沿用改前行为)。
 */

export type V2Member = {
  username: string;
  /** 余额展示串(服务端按 `@/lib/money` 换算好的;读失败为 null)。 */
  balance: string | null;
} | null;

export type V2PanelSpec = { title: string; body: ReactNode; actions?: ReactNode };
type ActionHandler = (action: string, el: HTMLElement) => void;

type SurfacesApi = {
  member: V2Member;
  /** 宽屏判定:null = 还没判(服务端 / 水合首帧)。 */
  wide: boolean | null;
  /** 提示条:一句话,2.3 秒后消失(设计稿 `notice()`)。 */
  notice: (message: string) => void;
  openPanel: (spec: V2PanelSpec) => void;
  closePanel: () => void;
  /** 注册页面私有动作:key 是完整动作名,或以 `/` 结尾的前缀(如 `vendor/`)。返回注销函数。 */
  registerAction: (key: string, handler: ActionHandler) => () => void;
  /** 登录层的挂载点(`#auth-layer`),给 `V2AuthLayer` 用。 */
  authEl: HTMLElement | null;
  setAuthOpen: (open: boolean) => void;
  /** 手机登录浮层(`V2AuthCover`,画在 `#stage` 里)开着吗;给 `V2AuthCover` 用。 */
  setAuthCover: (open: boolean) => void;
  /** 宽屏正文的挂载点(`.pc-body`),给 `V2Wide` 用。 */
  pcBodyEl: HTMLElement | null;
  setPcBodyEl: (el: HTMLElement | null) => void;
  /** 身后有没有站内页(点击时才算;没有 = 页头「‹」回 `/v2` 首页,T09b #19)。 */
  canGoBack: () => boolean;
  /** 「隐藏余额」开着吗(#27,X9):同屏所有金额一起藏 / 一起显,只此一份;不持久化(刷新即 false)。 */
  balanceHidden: boolean;
  setBalanceHidden: Dispatch<SetStateAction<boolean>>;
};

const SurfacesContext = createContext<SurfacesApi | null>(null);

export function useV2Surfaces(): SurfacesApi {
  const api = useContext(SurfacesContext);
  if (!api) throw new Error('useV2Surfaces 只能在 /v2 外壳(V2Shell)之内用');
  return api;
}

/** 页面注册自己的 `data-action`(公共分派之外的那些)。handler 变化不需要重新注册。 */
export function useV2Action(key: string, handler: ActionHandler): void {
  const { registerAction } = useV2Surfaces();
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => registerAction(key, (a, el) => ref.current(a, el)), [key, registerAction]);
}

const TOAST_MS = 2300;

function matchHandler(map: Map<string, ActionHandler>, action: string): ActionHandler | undefined {
  const exact = map.get(action);
  if (exact) return exact;
  for (const [key, fn] of map) if (key.endsWith('/') && action.startsWith(key)) return fn;
  return undefined;
}

export function V2SurfacesProvider({ member, wide, children }: { member: V2Member; wide: boolean | null; children: ReactNode }) {
  const router = useRouter();
  const [panel, setPanel] = useState<V2PanelSpec | null>(null);
  const [toast, setToast] = useState('');
  const [authOpen, setAuthOpen] = useState(false);
  const [authCover, setAuthCover] = useState(false);
  const [balanceHidden, setBalanceHidden] = useState(false);
  const [panelEl, setPanelEl] = useState<HTMLElement | null>(null);
  const [authEl, setAuthEl] = useState<HTMLElement | null>(null);
  const [pcBodyEl, setPcBodyEl] = useState<HTMLElement | null>(null);
  const handlers = useRef(new Map<string, ActionHandler>());
  const lastFocus = useRef<HTMLElement | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const titleId = useId();
  const pathname = usePathname();

  // 站内前进步数(#19):外壳挂载后地址每变一次 +1;那次变化若由浏览器后退 / 前进(popstate)引起则 −1(按后退算)。
  const depth = useRef(0);
  const popped = useRef(false);
  const seenPath = useRef<string | null>(null);
  useEffect(() => {
    const onPop = () => { popped.current = true; };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  useEffect(() => {
    if (seenPath.current !== null && seenPath.current !== pathname) {
      depth.current = popped.current ? Math.max(0, depth.current - 1) : depth.current + 1;
    }
    popped.current = false;
    seenPath.current = pathname;
  }, [pathname]);
  const canGoBack = useCallback(() => v2CanGoBack({
    depth: depth.current, referrer: document.referrer, origin: window.location.origin, historyLength: window.history.length,
  }), []);

  const notice = useCallback((message: string) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast(message);
    toastTimer.current = setTimeout(() => setToast(''), TOAST_MS);
  }, []);
  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);

  const openPanel = useCallback((spec: V2PanelSpec) => {
    if (!lastFocus.current && document.activeElement instanceof HTMLElement) lastFocus.current = document.activeElement;
    setPanel(spec);
  }, []);
  const closePanel = useCallback(() => {
    setPanel(null);
    const back = lastFocus.current;
    lastFocus.current = null;
    if (back?.isConnected) back.focus({ preventScroll: true });
  }, []);

  const registerAction = useCallback((key: string, handler: ActionHandler) => {
    handlers.current.set(key, handler);
    return () => {
      if (handlers.current.get(key) === handler) handlers.current.delete(key);
    };
  }, []);

  const dispatch = useCallback((action: string, el: HTMLElement) => {
    const guestDeposit = v2GuestDepositHref(action, member !== null, `${window.location.pathname}${window.location.search}`);
    if (guestDeposit) { router.push(guestDeposit); return; }
    const target = v2ActionTarget(action, member !== null);
    if (target.kind === 'comingSoon') {
      openPanel({
        title: target.title,
        body: <p>{target.text}</p>,
        actions: <button type="button" className="primary" data-action="panel-close">知道了</button>,
      });
      return;
    }
    const own = matchHandler(handlers.current, action);
    const shell = v2ShellAction(action, own !== undefined);
    if (shell?.kind === 'share') { void v2Share(window.location.origin, copyText, notice); return; }
    if (own) { own(action, el); return; }
    if (shell?.kind === 'href') { router.push(shell.href); return; }
    if (target.kind === 'href') { router.push(target.href); return; }
    if (action === 'panel-close') closePanel();
  }, [member, openPanel, closePanel, router, notice]);

  // 委托监听挂在 #app 上(panelEl 的父元素),覆盖 #pc / #stage / #dock / 浮层。
  useEffect(() => {
    const app = panelEl?.parentElement;
    if (!app) return;
    const fromEvent = (e: Event): HTMLElement | null => {
      const t = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-action]') : null;
      if (!t || !app.contains(t) || t.closest('[inert]')) return null;
      // 真链接交给浏览器(页面里用 <a href> 的入口不经分派)。
      if (t instanceof HTMLAnchorElement && t.getAttribute('href')) return null;
      return t;
    };
    const onClick = (e: MouseEvent) => {
      if (panelEl && e.target === panelEl) { closePanel(); return; }
      const t = fromEvent(e);
      if (!t) return;
      e.preventDefault();
      dispatch(t.dataset.action ?? '', t);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && panelEl && !panelEl.hidden) { closePanel(); return; }
      if (e.key === 'Tab' && panelEl && !panelEl.hidden) {
        const nodes = Array.from(panelEl.querySelectorAll<HTMLElement>('button,input,a[href],[tabindex="0"]')).filter((n) => !n.hasAttribute('disabled'));
        const first = nodes[0];
        const last = nodes[nodes.length - 1];
        if (first && last) {
          const active = document.activeElement;
          if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); return; }
          if (e.shiftKey && (active === first || !panelEl.contains(active))) { e.preventDefault(); last.focus(); return; }
        }
      }
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const t = fromEvent(e);
      if (!t || t.tagName === 'BUTTON') return;
      e.preventDefault();
      dispatch(t.dataset.action ?? '', t);
    };
    app.addEventListener('click', onClick);
    app.addEventListener('keydown', onKey);
    return () => {
      app.removeEventListener('click', onClick);
      app.removeEventListener('keydown', onKey);
    };
  }, [panelEl, dispatch, closePanel]);

  // 浮层开着时,底下的画面不可操作、不可聚焦(设计稿 syncSurfaces)。React 18 不认 inert 属性,在这里直接设。
  // 手机登录浮层(`authCover`,X12)画在 `#stage` 里,所以那一档不锁 `#stage` 本身,改锁它背后的首页(`[data-auth-behind]`)。
  useEffect(() => {
    const app = panelEl?.parentElement;
    if (!app) return;
    const locked = panel !== null || authOpen || authCover;
    for (const id of ['pc', 'dock']) app.querySelector(`#${id}`)?.toggleAttribute('inert', locked);
    app.querySelector('#stage')?.toggleAttribute('inert', panel !== null || authOpen);
    app.querySelectorAll('#stage [data-auth-behind]').forEach((el) => el.toggleAttribute('inert', authCover));
    authEl?.toggleAttribute('inert', panel !== null);
    const scroller = app.querySelector<HTMLElement>('#scroller');
    if (scroller) scroller.style.overflowY = locked ? 'hidden' : '';
  }, [panel, authOpen, authCover, panelEl, authEl]);

  // 弹层打开后把焦点放到关闭按钮上。
  useEffect(() => {
    if (panel && panelEl) panelEl.querySelector<HTMLElement>('.x')?.focus({ preventScroll: true });
  }, [panel, panelEl]);

  const api = useMemo<SurfacesApi>(() => ({
    member, wide, notice, openPanel, closePanel, registerAction, authEl, setAuthOpen, setAuthCover, pcBodyEl, setPcBodyEl, canGoBack,
    balanceHidden, setBalanceHidden,
  }), [member, wide, notice, openPanel, closePanel, registerAction, authEl, pcBodyEl, canGoBack, balanceHidden]);

  return (
    <SurfacesContext.Provider value={api}>
      {children}
      <div id="auth-layer" ref={setAuthEl} hidden={!authOpen} />
      <section id="panel" ref={setPanelEl} hidden={panel === null} />
      {panel && panelEl && createPortal(
        <article className="sheet" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
          <header className="sheet-head">
            <h2 id={titleId}>{panel.title}</h2>
            <button className="x" aria-label="关闭" type="button" data-action="panel-close">×</button>
          </header>
          {panel.body}
          {panel.actions ? <div className="panel-actions">{panel.actions}</div> : null}
        </article>,
        panelEl,
      )}
      <div id="toast" role="status" aria-live="polite">{toast}</div>
    </SurfacesContext.Provider>
  );
}

/**
 * 登录层(设计稿 `#auth-layer`)。登录 / 注册页(P1)把设计稿 login / register 模板整块放进来:
 * 挂载即打开、卸载即关闭;`close-auth`(遮罩与关闭按钮)交给 `onClose`。
 * 未登录点需登录的入口的约定是**跳 `/v2/login?next=`**(见 `v2-page-pattern.md`),不是就地弹层。
 */
export function V2AuthLayer({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const { authEl, setAuthOpen } = useV2Surfaces();
  useV2Action('close-auth', () => onClose());
  useEffect(() => {
    setAuthOpen(true);
    return () => setAuthOpen(false);
  }, [setAuthOpen]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return authEl ? createPortal(children, authEl) : null;
}

/**
 * 手机登录浮层(X12 · D-712,设计稿手机 `showAuth()`:登录卡盖在首页上,灰遮罩连底栏一起盖住)。
 * 与 `V2AuthLayer` 是同一件事的手机写法,**刻意不进 `#auth-layer`**:`createPortal` 在服务端没有挂载点,
 * 进 `#auth-layer` 就意味着服务端直出的第一帧没有表单 —— 那正是 D-678 ① 当初把手机登录卡放 `#stage` 的理由,PO 推翻 D-678 ① 后仍要保住。
 * 所以浮层直接画在 `#stage` 里(服务端直出即有):`auth.css` 把它钉在滚动区顶上(sticky、高 0、内容溢出铺满一屏),
 * 层级 6 与 `#auth-layer` 相同,压住底栏(层级 3);挂载后外壳锁底栏 / 滚动、背后首页设 inert(见上面那段 effect)。
 * `close-auth`(遮罩与「×」)交给 `onClose`;Esc 同宽屏。
 */
export function V2AuthCover({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const { setAuthCover } = useV2Surfaces();
  useV2Action('close-auth', () => onClose());
  useEffect(() => {
    setAuthCover(true);
    return () => setAuthCover(false);
  }, [setAuthCover]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return <div className="auth-cover">{children}</div>;
}

/**
 * 宽屏(≥1024px)正文。页面把设计稿 PC 版那棵树放进来,渲染到外壳宽屏骨架的 `.pc-body` 里
 * (侧栏与顶栏是外壳的,页面不画)。只在浏览器挂载后渲染 —— 首渲染返回 null,水合一致。
 */
export function V2Wide({ children }: { children: ReactNode }) {
  const { pcBodyEl } = useV2Surfaces();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return mounted && pcBodyEl ? createPortal(children, pcBodyEl) : null;
}
