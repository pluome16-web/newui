'use client';
import { openAuth } from '@/components/AuthModal';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { isBettingPath, isNfggMobileGamePath } from './gameRoutes';
import { isPromoPath } from './promoRoutes';
import {
  HomeOutlined, AppstoreOutlined, GiftOutlined, UserOutlined, WalletOutlined,
} from '@/components/ui/icons';

// 移动端玻璃 Tab 栏:**首页 / 游戏 / [充值大按钮] / 活动 / 我的**(2026-09-21 NFGG,设计稿 `tabbarHtml`)。
// 勘误(2026-09-21):三项文案改名 —— 大厅→首页、钱包→充值、优惠→活动。**地址一个都没变**
// (`/` · `/games` · `/wallet/deposit` · `/promotions` · `/account`),改的只是标签上的字;
// 桌面顶栏那一项仍叫「优惠」(它进的是优惠中心的五个标签,不只是活动)。
// 「优惠」进优惠中心(2026-09-11,原名「活动」):活动 / 签到 / 返水 / VIP / 奖金五个标签,
// 五个地址上都高亮(判定走 `promoRoutes`,与顶栏同源)。
// 中央钱包按钮进**钱包页**(`/wallet/deposit` —— 余额卡 + 充值/提现分段,默认停在充值;
// 2026-07-27 用户定)。它原来指向 `/wallet`,而那一页 2026-07-26 起只剩交易记录了 ——
// 玩家点「钱包」看到的是一堆流水而不是自己的钱。高亮按 `/wallet` 前缀:
// 充值/提现/交易记录/收款地址都算在钱包这一档里。
// 未登录则唤起登录弹窗。
export function MobileTabBarClient({ loggedIn }: { loggedIn: boolean }) {
  const pathname = usePathname();
  // 隐藏 Tab 栏的只有**下注页**(游戏详情 / 三方启动 / 六合彩):沉浸下注,底部让给投注面板。
  // 判定收进 `gameRoutes.isBettingPath` 单源(2026-07-30),与顶栏隐藏共用 ——
  // 此前这里手写 `startsWith('/games/') && !category`,把 7-28 新增的 `/games/provider/*`
  // 分厅页误伤了(手机进分厅后底部导航消失,正是 2026-07-26 修过的那类)。
  //
  // ⚠️ 勘误(2026-09-22 NFGG 手机批):「下注页一律不渲染」只剩**六合彩**这一档了。
  // 自研对局页与三方启动页在手机上按设计稿**恢复底部导航**(两份稿子的 `tabbarHtml` 都画着它,
  // 「游戏」那一项还是高亮的),判定走 `gameRoutes.isNfggMobileGamePath` —— 与顶栏那一半
  // (`StickyChrome`)**共用同一个函数**。各判一次的形态是「顶栏回来了、底栏没回来」,
  // 而那正是 2026-09-21 那一批留下的状态:玩家在这两页上看到的是两代设计拼在一起。
  // 六合彩不在这一档里(它自己的投注面板要占满底部),桌面本来就 `lg:hidden`,不受影响。
  // 「游戏」那一项在 `/games` 底下的**每一页**都高亮:厅 / 分类厅 / 分厅 / 自研对局 / 三方启动,
  // 设计稿那四份稿子的 `tabbarHtml` 里这一项全是 true。原来是精确匹配 `=== '/games'` ——
  // 那时下注页根本不渲染 Tab、分类厅也没人核过,于是玩家从厅点进分类后底栏一项都不亮。
  //
  // ⚠️ **这个文件里不许出现块注释的收尾符**:上面第 26 行那句行注释里带着字面的
  // `/games/provider/` 加一个星号,好几道守卫的「去注释」是**先去块注释**的 ——
  // 只要本文件后面任何地方出现一个收尾符,那个正则就会把中间整段代码当成注释吞掉,
  // 于是守卫扫不到真正的判定行、却红在一句与它无关的话上(2026-09-22 实撞,查了两轮)。
  // ⚠️ 勘误(2026-09-23 NFGG 六合彩):`/lottery/*` **不再排除**。设计稿的六合彩投注页
  // 画着底部导航(「游戏」高亮),注单坞让到它上面 —— 原来的理由是「沉浸下注,底部让给投注面板」,
  // 而设计稿把坞与底栏叠成了两层。坞的定位见 `LotteryPlay` 里那段注释。
  const isBetting = isBettingPath(pathname);
  if (isBetting && !isNfggMobileGamePath(pathname)) return null;
  const active = (href: string) => (href === '/' ? pathname === '/' : pathname.startsWith(href));

  const centerBtn = (
    <span
      className="-mt-7 flex h-12 w-12 items-center justify-center rounded-full text-lg"
      style={{
        background: 'linear-gradient(135deg, var(--au-acc-from), var(--au-acc-to))',
        color: 'var(--au-onacc)',
        boxShadow: 'inset 0 1px 0 rgba(255,255,255,.4), 0 8px 22px -6px var(--au-accglow)',
      }}
    >
      <WalletOutlined />
    </span>
  );

  return (
    <nav className="au-tabbar glass fixed z-40 flex items-center justify-around px-2 pt-2.5 lg:hidden">
      <Link href="/" className="au-tab" data-active={active('/')}>
        <span className="text-lg leading-none"><HomeOutlined /></span>首页
      </Link>
      <Link href="/games" className="au-tab" data-active={pathname.startsWith('/games')}>
        <span className="text-lg leading-none"><AppstoreOutlined /></span>游戏
      </Link>
      {loggedIn ? (
        <Link href="/wallet/deposit" className="au-tab" data-active={pathname.startsWith('/wallet')} aria-label="充值">
          {centerBtn}充值
        </Link>
      ) : (
        <button type="button" onClick={() => openAuth('login')} className="au-tab" aria-label="登录后充值">
          {centerBtn}充值
        </button>
      )}
      <Link href="/promotions" className="au-tab" data-active={isPromoPath(pathname)}>
        <span className="text-lg leading-none"><GiftOutlined /></span>活动
      </Link>
      <Link href="/account" className="au-tab" data-active={active('/account')}>
        <span className="text-lg leading-none"><UserOutlined /></span>我的
      </Link>
    </nav>
  );
}
