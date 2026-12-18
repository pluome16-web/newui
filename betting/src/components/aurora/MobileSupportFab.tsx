'use client';
import { usePathname } from 'next/navigation';
import { CustomerServiceOutlined } from '@/components/ui/icons';
import { openSupport } from '@/lib/openSupport';
import { isBettingPath, isNfggMobileGamePath } from './gameRoutes';

/**
 * 手机端客服悬浮钮(2026-09-21 NFGG,设计稿 `docs/prototypes/2026-09-21-nfgg-h5-首页.html` 的 `.sup-fab`)。
 *
 * ── 它解决的问题 ─────────────────────────────────────────────────────────────
 * 客服 widget 自带的悬浮球在 `<1024px` 被摁住(它停在右下角,而那一格是底部 Tab 的「我的」——
 * 2026-08-10 实机撞过,见 `lib/openSupport.ts`)。于是移动端一直没有**全局**客服门:
 * 已登录要先进「我的」,未登录要先点开登录弹窗。设计稿把这个门补回来了。
 *
 * ── 三条口径 ─────────────────────────────────────────────────────────────────
 * ① **绝不占右下角**:位置由 `--au-tabbar-b` + `--au-tabbar-h` 算出来,停在 Tab 栏**上方**。
 *    两个数都是令牌,Tab 栏高度 / 浮起距离改了它自己跟着走 —— 各写一个数的话,切一次气质就叠上去了;
 * ② **下注沉浸页不渲染**:判定走 `isBettingPath` 单源,与顶栏 / 底部 Tab 的隐藏同一个函数
 *    (各写一遍的形态是「Tab 藏了、球还浮在投注面板上」);
 *    勘误(2026-09-22):这一档现在只剩**六合彩**。自研对局页与三方启动页在手机上按设计稿
 *    恢复了全局 chrome(两份稿子的 `.sup-fab` 都画着这颗球),判定同样走 `isNfggMobileGamePath` ——
 *    与顶栏、底部 Tab **同一个函数**。三处各判一次的形态是「顶栏和 Tab 回来了、球没回来」;
 * ③ **租户没接客服就整个不渲染**(由 layout 按 `isSupportEnabled` 决定要不要挂它)——
 *    点了没反应的入口比没有入口更糟。调起动作仍然走 `openSupport` 单源。
 *
 * ⚠️ `lg:hidden`:桌面有 widget 自己的悬浮球,这里再放一颗就是同一入口一屏两处。
 */
export function MobileSupportFab() {
  const pathname = usePathname();
  // 六合彩(`/lottery/*`)2026-09-23 起也渲染:设计稿那一页画着这颗球。
  // 它的位置读 `--au-tabbar-*`,底栏在那一页也回来了,所以自动停在底栏上方。
  if (isBettingPath(pathname) && !isNfggMobileGamePath(pathname)) return null;
  return (
    <button type="button" onClick={openSupport} className="nfgg-supfab glass z-40 lg:hidden" aria-label="在线客服">
      <CustomerServiceOutlined />
    </button>
  );
}
