'use client';

import { useEffect, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import '../w2.css';
import './shell.css';
import '../common/subpage.css';
import { V2_WIDE_QUERY, v2ScaleVars } from '@/lib/v2/wide';
import { V2SurfacesProvider, type V2Member } from '../common/V2Surfaces';
import { V2BrandProvider, type V2Brand } from '../common/V2Brand';
import Dock from '../common/Dock';
import PcFrame from './PcFrame';
import V2Support from './V2Support';
import { useV2LiveBalance } from './useV2LiveBalance';

/**
 * /v2 新玩家前端的外壳(T01b 建结构,T02 接进 `src/app/v2/layout.tsx` 并接上交互)。
 *
 * 照搬设计稿 `#app` 那一层骨架(design-diff.md §1.1 末行):`#pc`(宽屏骨架)· `#scroller>#stage`(手机画面,
 * 页面内容放这里)· `#dock`(底栏)· `#auth-layer` · `#panel` · `#toast`(后三个由 `V2SurfacesProvider` 渲染与管理)。
 *
 * 根元素是 `.w2`(设计稿的 html/body 层;样式全部收在它之下),里面才是 `main#app`(手机框 / 宽屏画布)。
 *
 * **手机 / 宽屏判定**(PRD §2 目标②,只按宽度):浏览器里 `matchMedia(V2_WIDE_QUERY)` 并监听 change,
 * 判定后根上挂 `data-w2-wide`、`#app` 挂设计稿的 `.pc-app`。服务端与水合首帧不取浏览器值(`wide = null`),
 * 这段时间由 `shell.css` 的「没有 JS 判定时」媒体查询兜住外观。切换宽度只改类名,不重挂页面 —— 登录态在
 * 服务端会话里,本来就不随布局变。
 */
export type V2ShellProps = {
  /** 当前会话(服务端布局传入);null = 未登录。 */
  member: V2Member;
  /** 本租户品牌(服务端布局按 Host 取,T09a):logo 位与 `main#app` 的无障碍名称都用它,不写设计稿那家的名字。 */
  brand: V2Brand;
  /** 本站停用了吗(服务端布局判,与旧站根布局同一判定):顶上画一条横幅,话与旧站同一句(D-765)。 */
  suspended?: boolean;
  /** 本站接的在线客服(服务端布局取,与旧站根布局同一个函数);没接为 null。 */
  support?: { origin: string; slug: string } | null;
  /** 页面(手机画面),放进 `#stage`。宽屏正文由页面用 `V2Wide` 放进宽屏骨架。 */
  children?: ReactNode;
};

/** 宽屏判定 + 设计稿缩放变量(`--s` / `--design-height` / `--nav-h`,设计稿 `size()`)。 */
function useWideMode(appRef: RefObject<HTMLElement>): boolean | null {
  const [wide, setWide] = useState<boolean | null>(null);
  useEffect(() => {
    const mq = window.matchMedia(V2_WIDE_QUERY);
    const sync = () => setWide(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);
  useEffect(() => {
    const app = appRef.current;
    if (!app || wide === null) return;
    const apply = () => {
      // 有停用横幅时手机画面矮一截,「一屏高」按滚动区算;平时两者相等。宽屏滚动区不显示(高 0),用 #app 的。
      const height = app.querySelector('#scroller')?.clientHeight || app.clientHeight;
      const vars = v2ScaleVars(app.clientWidth, height, wide);
      if (vars) for (const [k, v] of Object.entries(vars)) app.style.setProperty(k, v);
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(app);
    return () => ro.disconnect();
  }, [appRef, wide]);
  return wide;
}

export default function V2Shell({ member: serverMember, brand, suspended = false, support = null, children }: V2ShellProps) {
  const member = useV2LiveBalance(serverMember);
  const appRef = useRef<HTMLElement>(null);
  const wide = useWideMode(appRef);
  return (
    <div className="w2" data-w2-wide={wide === null ? undefined : wide ? '1' : '0'}>
      <main id="app" ref={appRef} aria-label={brand.name} className={wide ? 'pc-app' : undefined} data-suspended={suspended || undefined}>
        {suspended && <div role="alert" className="w2-suspended">本站已停止运营:游戏与充值已关闭,您的余额可正常提现(钱包 → 提现)。</div>}
        <V2BrandProvider brand={brand}>
        <V2SurfacesProvider member={member} wide={wide}>
          <div id="pc" hidden={wide === false}>
            <PcFrame />
          </div>
          <div id="scroller">
            <div id="stage">{children}</div>
          </div>
          <div id="dock">
            <Dock />
          </div>
          <V2Support support={support} />
        </V2SurfacesProvider>
        </V2BrandProvider>
      </main>
    </div>
  );
}
