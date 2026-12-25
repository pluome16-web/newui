import { cookies } from 'next/headers';
import { getCurrentUser, isSignedInOnSuspendedSite } from '@/lib/auth';
import { DEMO_HOME_COOKIE } from '@/lib/demoModeConfig';
import { resolveTenant, tenantById } from '@/lib/tenant';
import { loadHomePage } from '@/lib/homePage';
import { BannerCarousel } from '@/components/lobby/BannerCarousel';
import { AnnouncementBanner } from '@/components/AnnouncementBanner';
import { HomeGuestCard } from '@/components/home/HomeGuest';
import { HomeBalanceCard } from '@/components/home/HomeBalanceCard';
import { HomeBalanceBar, HomeLotteryCard } from '@/components/home/HomeLotteryCard';
import { HomeCategoryCards } from '@/components/home/HomeCategoryCards';
import { HomeFloors } from '@/components/home/HomeFloors';
import { PcHome } from '@/components/home/PcHome';

// 首页(2026-09-20 亚洲版首页,PRD `docs/prd/2026-09-20-asia-home.md`):接真实数据,静态稿整体退场。
// 设计稿 `docs/prototypes/2026-09-20-asia-home.html`(手机 390 / 电脑 1280 两份并排)。
//
// ── 这一页的分工 ────────────────────────────────────────────────────────────
// 服务端组件只做一件事:`loadHomePage` 把各功能**现成的读侧**并发取回来(每一块独立失败、失败落 warn、不整页白屏),
// 然后按版面摆。**不写任何业务数据**(纯读页):唯一的「写」是玩家点「去领取 / 立即签到」跳到既有页面,
// 由那些页面自己的幂等锚兜住。租户来源只有两条合法渠道:登录用会话、未登录用 Host。
//
// ── 两端版面 ────────────────────────────────────────────────────────────────
//  · 手机(2026-09-21 起 NFGG,设计稿 `docs/prototypes/2026-09-21-nfgg-h5-首页.html`):
//    Banner → 公告 → (未登录)欢迎卡 / **余额卡(已登录:余额 + 昨日返水 + 待领返水 + 签到/推广/客服三格)
//    → 游戏大厅瓷砖(区块头 + 大卡 + 两张横卡 + 横滑小块)** → 热门 / 最近玩过两行横滑;
//  · 电脑:勘误(2026-09-23,PRD `docs/prd/2026-09-23-pc-nfgg-desktop.md`):原来是「Banner → 公告 → 楼层,单栏」,
//    现在整页换成 NFGG PC 原型(`PcHome`,只在 ≥1024px 显示);上面三块在电脑端隐藏。
// 勘误(2026-09-20 PO 三次定,以最后一次为准):**「非游戏宫格」「领优惠」两块两端整块删除;电脑端右栏整块删除;手机的六合彩开奖卡也删除**;
// 晚上照参考截图,在手机原来放开奖卡的位置加回三块**新设计**:可用余额卡、游戏一级分类卡片、四个圆形按钮(只在手机,`lg:hidden` 容器,CSS 显隐,
// 同一份内容只渲染一次)。**底部的楼层两端都保留**(PO 明确:不删)。被删各块的组件、判定、专用样式与首页对应的取数一并删除(没有消费方就不留、不取)。
// 手机的主栏与「欢迎 / 余额 / 分类 / 按钮」几组的先后顺序靠 `display: contents` + `order-*` 摆。
// 空块的包装 div 用 `empty:hidden`:组件返回 null 时不留下一段 flex 间距。
export const dynamic = 'force-dynamic'; // 个人态跟会话走,不能静态化

export default async function HomePage() {
  const user = await getCurrentUser().catch(() => null);
  // 租户来源只有两条合法渠道:登录用会话里的租户,未登录用 Host。
  const tenant = user ? await tenantById(user.tenantId) : await resolveTenant();
  // 演示「开奖版」的版式标记(PRD 2026-09-23-mobile-demo-panel §11)。是不是真用开奖版由 `demoHomeVariant` 判(开关 + 演示号 + 标记),这里只转交。
  let data = await loadHomePage({ tenant, user, demoCookie: cookies().get(DEMO_HOME_COOKIE)?.value ?? null });

  // 本站停用时已登录的玩家:个人数据按访客取(领取、签到都不开放),但不再请他登录 —— 收起欢迎卡,点游戏不弹登录框。
  if (!user && (await isSignedInOnSuspendedSite())) data = { ...data, loggedIn: true, guest: null };

  return (
    <div className="flex flex-col gap-4">
      {/* 每页有且只有一个 h1;首页的视觉主角是 Banner,没有可见大标题,用视觉隐藏的 h1 补上(读屏与搜索引擎靠它认页) */}
      <h1 className="sr-only">{data.tenantName} · 游戏大厅</h1>

      {/* 勘误(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop §3.2-1):**电脑端首页整页换成 NFGG PC 原型**(下面的 `PcHome`),
          这三块(Banner / 公告条 / 楼层)从此**只在手机出现**(各自加 `lg:hidden`);手机上的标记与顺序一个字没动。
          外层原来的 `lg:flex …` 是给电脑单栏用的,电脑端没有内容了,只留 `contents`(手机上本来就是 `contents`)。 */}
      <div className="contents">
        <div className="order-1 empty:hidden lg:hidden"><BannerCarousel slides={data.banners} /></div>
        <div className="order-2 empty:hidden lg:hidden"><AnnouncementBanner ann={data.notice} /></div>
        <div className="order-5 lg:hidden"><HomeFloors floors={data.floors.floors} empty={data.floors.empty} loggedIn={data.loggedIn} /></div>
      </div>

      {/* 只有手机有:未登录欢迎卡(登录 / 注册入口)、可用余额卡(已登录)、游戏一级分类卡片、四个圆形按钮。
          电脑端首页没有这一块(PO 2026-09-20:电脑首页右栏所有内容删除)。
          手机首页的客服入口在四个按钮里(「在线客服」,租户接了才有);电脑端首页没有客服入口,由悬浮球承担。 */}
      <div className="contents lg:hidden">
        {/* 欢迎卡与余额卡是**同一个位置的两种登录态**(未登录 / 已登录),所以共用 order-3,不会同时出现。 */}
        <div className="order-3 empty:hidden">{data.guest && <HomeGuestCard headline={data.guest} rebateEnabled={data.rebateEnabled} />}</div>
        {/* 演示「开奖版」(只有演示账号点了「演示 2」才会是 lotto):余额压成窄条 + 六合彩开奖卡,占余额卡那个位置;
            其余一律余额卡版。两版共用同一份账户读侧 / 三格 / 待领(PRD §11.2「两套并存」)。 */}
        {data.variant === 'lotto' && data.account ? (
          <div className="order-3 flex flex-col gap-2.5">
            <HomeBalanceBar account={data.account} />
            {data.lottery && <HomeLotteryCard lottery={data.lottery} cells={data.cells} claim={data.claim} />}
          </div>
        ) : (
          <div className="order-3 empty:hidden">{data.account && <HomeBalanceCard account={data.account} claim={data.claim} cells={data.cells} />}</div>
        )}
        <div className="order-4 empty:hidden"><HomeCategoryCards cards={data.categoryCards} halls={data.halls} /></div>
      </div>

      {/* 电脑端(≥1024px)首页:NFGG PC 原型(Hero · 跑马灯 · 游戏大厅 · 合作厂商 · 六合彩速递 · 优惠·公告 · APP 下载)。
          组件自己带 `hidden lg:block`(CSS 显隐,两端都在 DOM 里、首渲染一致);数据只用上面这一份 `loadHomePage` 的结果,
          它没有的(六合彩 / 公告)由组件在电脑端挂载后调现有接口按需取,手机不发这两个请求。 */}
      <PcHome
        tenantName={data.tenantName} loggedIn={data.loggedIn} guest={data.guest}
        categoryCards={data.categoryCards} halls={data.halls} floors={data.floors.floors} claim={data.claim} cells={data.cells}
      />
    </div>
  );
}
