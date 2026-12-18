'use client';
import { usePathname } from 'next/navigation';
import { useSiteTime } from './SiteTime';
import { isBettingPath, isInhouseGamePath } from './gameRoutes';

// 玩家端页脚。六合彩投注页在移动端沉浸展示,页脚是噪音 → 移动隐藏、桌面保留。
// 客户端组件:根 layout 是服务端组件,客户端导航不会重渲染它;这里用 usePathname 每次导航重算。
//
// **下注沉浸页双端都不渲染**(2026-08-17 用户要求):顶栏与底部 Tab 早就在这一页隐藏了
// (`isBettingPath` 单源),页脚是这套沉浸里最后一块没让路的 chrome —— 它顶着游戏画面
// 往上挤,而玩家在这一页不会去读版权行。判据与另外两处共用同一个函数,新增下注子路径时
// 三处一起生效,不会出现「顶栏藏了、页脚还在」。
//
// ⚠️ 站点时区(UTC+8)那行的落点因此在这一页消失。这是可接受的:它的作用是让玩家知道
// 「活动截止/签到日按哪个钟算」,而下注沉浸页没有这类判断;其余每一页都还在。
export function AppFooter({ brandName }: { brandName: string }) {
  const pathname = usePathname();
  const tz = useSiteTime();
  const hideOnMobile = pathname.startsWith('/lottery/');
  const inhouseGame = isInhouseGamePath(pathname);
  if (isBettingPath(pathname) && !inhouseGame) return null;
  return (
    <footer
      // `lg:!hidden`(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop):电脑端页脚换成 `PcFooter`(原型四列通栏),这一份只留给手机
      className={`mt-2 border-t px-2 pb-24 pt-5 text-xs lg:pb-4 ${inhouseGame ? 'lg:hidden' : hideOnMobile ? 'hidden lg:block' : ''} lg:!hidden`}
      style={{ borderColor: 'var(--au-hair)', color: 'var(--au-sub)' }}
    >
      <span>© 2026 {brandName}. All rights reserved.</span>
      {/* **站点时区必须能看见**(ADR-42 规则 1)。全站时间都按这个钟显示,
          看不见按哪个钟切,玩家对活动截止/签到日有疑问时只能猜,客服也没法解释。
          放页脚是因为它是唯一在每一页都渲染、又不抢注意力的位置。 */}
      <span className="ml-3">站点时间 {tz.tzLabel}</span>
    </footer>
  );
}
