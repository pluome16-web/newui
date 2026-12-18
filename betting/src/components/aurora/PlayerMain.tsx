'use client';
import { usePathname } from 'next/navigation';
import { isBettingPath, isInhouseGamePath } from './gameRoutes';

// 玩家端 `<main>` 外壳。存在的唯一理由:**普通页面的底部留白要避开底部 Tab,
// 而底部 Tab 在下注沉浸页是隐藏的** —— 两件事本来就该同一个判据,却分别写在两个文件里,
// 于是下注页底下白白空着一截,而没有任何东西会报错。
//
// 判据与顶栏隐藏、底部 Tab 隐藏、页脚隐藏共用 `isBettingPath` 单源;
// 新增下注子路径时四处一起生效。
//
// 为什么必须是客户端组件:根 layout 是服务端组件,App Router 客户端导航时不会重渲染它 ——
// 把路径判断写在 layout 里,首屏算出的 class 会一直粘着(与 StickyChrome 同一条理由)。
export function PlayerMain({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  // 自研对局页的底栏净空(2026-09-22 NFGG):手机上底部 Tab 在这一页**是渲染的**
  // (见 `MobileTabBarClient` 的勘误),而它是 `position:fixed` —— 不让出净空的话,
  // 页面最底下那一截(历史列表末行、页脚)会被它盖住。
  // 这里给的是**类名不是内边距**:净空读 `--au-tabbar-b + --au-tabbar-h`(底栏几何的单源),
  // 而普通页的 `pb-8` 是个与底栏几何无关的留白值,两者混用必然漂。
  // ⚠️ **三方启动页不在这一档**:那一页是定高的(`.nfgg-provider-game` 自己按同一组变量
  // 减掉了底栏),再加一层内边距就会把画面顶出去。
  const inhouseGame = isInhouseGamePath(pathname ?? '');
  return (
    <main className={`w-full flex-1 ${inhouseGame ? 'nfgg-inhouse-player-main' : ''} ${isBettingPath(pathname ?? '') ? '' : 'pb-8 lg:pb-2'}`}>
      {children}
    </main>
  );
}
