'use client';
import { usePathname } from 'next/navigation';
import { isBettingPath, isNfggMobileGamePath } from './gameRoutes';

// 吸顶 chrome 容器:现在只有顶栏一行(品类条 2026-08-16 并进顶栏,中奖跑马灯 2026-09-13 PO 定删除),
// **常驻,不随滚动收起**(2026-07-25 用户定)。因此高度恒定,`sticky` 即可 —— 不需要脱离文档流,也不需要占位条。
// ⚠️ 高度恒定 → 有两处按它写死了吸顶偏移:`PromoNav` 桌面竖栏的 `lg:top-[…]`、`globals.css` 的 `.au-halls` top。
// 这里加减一行,那两处要一起改。
//
// 曾经做过「下滚收起行二行三」,连修四轮才稳:
//   ① 收起改变文档总高 → 贴底时滚动位置被浏览器夹回 → 误判成上滚 → 来回鬼畜;
//   ② 用静默期挡夹回 → 把展开也挡住,「重新出现太慢」;
//   ③ 根因其实是布局:动画每帧改变文档高度 → 顶栏移出文档流才治本;
//   ④ 动画动的是 max-height(上限 160 vs 真实 92)→ 43% 时长在空转 → 展开「弹一下然后卡住」。
// 机制已整体移除,这段留作教训索引:**高度会变的吸顶栏,代价比看起来大得多。**
// 通用结论(展开/收起动画用网格 1fr↔0fr、被动画层不许有 padding)已提炼进
// `.claude/rules/frontend-aurora.md`,与本组件解耦。
//
// 为什么必须是客户端组件:根 layout 是服务端组件,App Router 客户端导航时**不会**
// 重新渲染它 —— 把「当前路径」判断写在 layout 里,首屏算出的 class 会一直粘着,
// 从大厅切到「我的」不生效、刷新才对。这里用 usePathname 每次导航重算。
export function StickyChrome({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  // ⚠️ **手机端不再有「整页隐藏顶栏」这一档**(2026-09-21 NFGG,PO 2026-09-22 确认
  // 「一切按照昨天和今天新的来」)。2026-07-26 起「我的」整棵、优惠中心五页与六合彩投注页
  // 在手机上是沉浸展示(顶栏被判为噪音、返回箭头在页头上);NFGG 设计稿**每一页都画着品牌顶栏**,
  // 所以那个判定(以及它用的两处路由 import 与那个「手机隐藏」标记类)整条退役,
  // 不留死变量、不留死类名 —— 这个仓库有死名守卫,而守卫是按名字扫的,注释里写出那个名字它也会红。
  // 要把某一页重新收进沉浸态,照下面下注页那一档的写法新写一个判定。
  // 下注沉浸页:**桌面仍然全隐藏**(2026-07-30 用户拍板,理由见下);
  // 手机按 NFGG 设计稿**恢复品牌顶栏** —— 自研对局页与三方启动页两类,判定走 `gameRoutes` 单源。
  // 六合彩投注页不在这一档里(它走自己的投注壳),手机顶栏由上面那条退役覆盖到。
  //
  // 桌面为什么还藏:玩家进游戏后任务只有一个,品类条是噪音;账户条的余额与充值由页内
  // GameHeader + GameWallet 承接(充值走游戏内弹窗 —— 7-27 保留的那个例外正是为此)。
  if (isBettingPath(pathname)) {
    if (isNfggMobileGamePath(pathname)) {
      // 手机显示、桌面隐藏。`au-head-off` **不能挂**:挂了 `--au-head-h` 会被归零,
      // 而手机这一档顶栏是真的占位的(正文要给它让出高度)。
      return <div className="au-head block lg:hidden"><div className="au-head-in flex flex-col gap-2">{children}</div></div>;
    }
    return <div className="au-head au-head-off hidden">{children}</div>;
  }

  // 两层是刻意的,各管一件事(2026-09-20 气质通栏):
  //   `.au-head` —— 吸顶、上留白、非玻璃档的通栏底色与分隔线。**它铺满可视区宽度**,
  //     所以必须住在限宽内容列外面(理由见 layout.tsx 那段注释)。
  //   `.au-head-in` —— 把栏里的内容收回与正文同一根 `max-w-[var(--au-col-max)]` 内容列,
  //     这样大屏上品牌与账户区和下方卡片左右对齐(PO 2026-09-20 选「背景通栏、内容居中限宽」)。
  // 玻璃档下 `.au-head` 完全透明、只提供 12px 上留白,观感与它还长在内容列里时逐像素相同。
  // `au-head-off` 标记是给**别人**看的:顶栏不占位时,正文那一列的最小高度、
  // 游戏厅左竖条、优惠中心左竖栏都不该再给它让出 66px(让了的话短页面的页脚会上移一截,
  // 实拍逮到过)。它们是兄弟不是祖先,所以只能由 `.au-shell` 用 `:has()` 把 `--au-head-h` 归零。
  return (
    // `lg:hidden`(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop):电脑端顶栏换成 `PcNav`(根布局 `hidden lg:block` 那一格);
    // 这里在电脑上**只藏不卸** —— 里面的余额胶囊是「钱变了 → 整页重算」的唯一挂点。
    <div className="au-head block lg:hidden">
      <div className="au-head-in flex flex-col gap-2">
        {children}
      </div>
    </div>
  );
}
