import type { Metadata } from 'next';
import { headers, cookies } from 'next/headers';
import { isAdminSurface } from '@/lib/adminSides';
import { isPlayerUiV2Path } from '@/lib/playerUiV2Config';
import './globals.css';
// 电脑端(≥1024px)NFGG PC 原型样式,每份整份包在 min-width:1024px 里,手机读不到(PRD 2026-09-23-pc-nfgg-desktop)。
import '@/styles/pc/base.css';
import '@/styles/pc/shell.css';
import '@/styles/pc/home.css';
import '@/styles/pc/hall.css';
import '@/styles/pc/game.css';
import '@/styles/pc/wallet.css';
import '@/styles/pc/promo.css';
import '@/styles/pc/lottery.css';
import '@/styles/pc/account.css';
import { resolveTenant, tenantBrandName, tenantTzOffsetMin, tenantLogoUrls } from '@/lib/tenant';
import { skinInitScript, DAY_NIGHT_KEY, LEGACY_DAY_NIGHT_KEYS } from '@/lib/skinSpec';
import { DEFAULT_TZ_OFFSET_MIN } from '@/lib/reportWindow';
import { SiteTimeProvider } from '@/components/aurora/SiteTime';
import { playerSiteMeta } from '@/lib/siteMeta';
import { AuroraBackground } from '@/components/aurora/AuroraBackground';
import { TopBar } from '@/components/aurora/TopBar';
import { MobileTabBar } from '@/components/aurora/MobileTabBar';
import { StickyChrome } from '@/components/aurora/StickyChrome';
import { TrackBeacon } from '@/components/aurora/TrackBeacon';
import { AppFooter } from '@/components/aurora/AppFooter';
import { PlayerMain } from '@/components/aurora/PlayerMain';
import { SupportWidget } from '@/components/aurora/SupportWidget';
import { MobileSupportFab } from '@/components/aurora/MobileSupportFab';
import { MobileFeedbackHosts } from '@/components/aurora/MobileFeedback';
import { SkinPanel } from '@/components/aurora/SkinPanel';
import { DemoPanel } from '@/components/aurora/DemoPanel';
import { demoSlotsAvailable, demoActiveSlot, DEMO_HOME_COOKIE } from '@/lib/demoModeConfig';
import { supportWidgetParams } from '@/lib/supportIntegration';
import { getSessionUserId } from '@/lib/session';
import { WalletModals } from '@/components/WalletModals';
import { AuthModal } from '@/components/AuthModal';
import { FIAT_DEPOSIT_CURRENCIES } from '@/lib/money';
import { loadCategoryEntries } from '@/components/aurora/CategoryBar';
import { PcNav } from '@/components/aurora/pc/PcNav';
import { PcFooter } from '@/components/aurora/pc/PcFooter';
import { PcDock } from '@/components/aurora/pc/PcDock';
import { PcSupFab } from '@/components/aurora/pc/PcSupFab';
import { PcToastHost } from '@/components/aurora/pc/PcToastHost';

// 标题跟着**租户品牌**走,不是静态常量 —— 静态的那份会让所有租户的标签页
// 都显示供货方的名字(判定与理由见 `siteMeta.ts`)。
//
// 后台自己覆盖标题(各侧 layout),所以这里对后台地址直接返回空,
// 省掉一次纯浪费的租户查询;/play 是租户站点的一部分,照常给品牌名。
// 注意这个判断与下面 `isBare` **刻意不同**:isBare 管的是"渲不渲染玩家外壳"。
//
// 判据走 `isAdminSurface` 而不是自己写前缀(2026-08-13):后台从一个前缀变成两个
// (`/admin` + `/platform`),三处各写一遍的话,漏掉一处的表现是平台后台顶着玩家端的
// 站点标题 —— 不报错,只有肉眼看得见。
export async function generateMetadata(): Promise<Metadata> {
  if (isAdminSurface(headers().get('x-pathname') ?? '')) return {};
  return playerSiteMeta(tenantBrandName(await resolveTenant()));
}

// 首帧脚本,在页面画出来之前跑完,所以不闪:
// ① 昼夜:**默认夜间**(PO 2026-09-23,PRD 2026-09-23-pc-nfgg-desktop §3.1,全站手机 + 电脑一致)。
//    服务端直出的 `<html>` **不带** `data-mode`(= 夜),这里只在玩家**手动选过明亮**时加上 `data-mode="light"` ——
//    脚本没跑到(禁用 JS / 出错)时也是夜间。
//    勘误(2026-09-23):2026-09-19 起曾是「默认明亮」(PRD 2026-09-19-player-skin-switcher §3.6),已按 PO 当日拍板推翻;
//    更早的「没选过就跟随系统」仍然不许回来,这里不许出现 `prefers-color-scheme`(test/skinSwitcher.test.ts 钉着)。
// ② 换肤:恢复本标签页里选过的配色 / 气质 / 字体,取值表与校验由 `skinSpec` 生成,不手抄。
// (旧的 data-rail 侧栏展开态已随左侧栏一起删除。)
const CHROME_INIT = `(function(){try{
${LEGACY_DAY_NIGHT_KEYS.map((k) => `localStorage.removeItem(${JSON.stringify(k)});`).join('')}
if(localStorage.getItem(${JSON.stringify(DAY_NIGHT_KEY)})==='light')document.documentElement.setAttribute('data-mode','light');
}catch(e){}
${skinInitScript()}
})();`;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // 两侧后台(`/admin` 租户 · `/platform` 平台)与三方游戏 iframe(`/play/*`)
  // 是独立外壳,不渲染玩家 chrome。漏掉任一侧的表现是**那个后台被套上极光背景、
  // 顶栏三行、底部 Tab** —— typecheck 与单测全绿,只有打开浏览器才看得见。
  // 新版玩家前端 `/v2` 自带外壳(PRD 2026-12-19-new-ui-v2-integration §11 E),判据是「等于 /v2 或以 /v2/ 开头」,不误伤 `/v2x`。
  const pathname = headers().get('x-pathname') ?? '';
  const isBare = isAdminSurface(pathname) || pathname.startsWith('/play') || isPlayerUiV2Path(pathname);

  if (isBare) {
    return (
      <html lang="zh-CN">
        <body>{children}</body>
      </html>
    );
  }

  const tenant = await resolveTenant();
  const brandName = tenantBrandName(tenant);
  // AI 客服接入(2026-08-10)。**未开通时 `params` 为 null,下面一个字都不输出** ——
  // 不输出空 script、不输出注释。半开状态在 `isSupportEnabled` 里已经被判成未开通。
  const supportParams = supportWidgetParams(tenant);
  // 只用来决定「要不要去换凭条」,不取用户任何字段 —— 身份字段在换凭条接口那边组装。
  const supportAuthed = supportParams ? !!(await getSessionUserId()) : false;
  // 手机「演示」面板(PRD 2026-09-23-mobile-demo-panel):**只有开了演示模式的站点才渲染**,
  // 没开的站点连会话都不多查一次。`demoSlotsAvailable` 在开关关着时返回空数组。
  const demoSlots = demoSlotsAvailable(tenant?.config);
  const demoUserId = demoSlots.length > 0 ? await getSessionUserId() : null;
  // 电脑端外壳(PRD 2026-09-23-pc-nfgg-desktop):页脚「游戏」一列与顶栏同源的品类清单、品牌方形 logo
  const pcCats = await loadCategoryEntries();
  const logoMark = tenantLogoUrls(tenant).mark;

  return (
    // 配色只认前台换肤面板(`data-skin`,首帧脚本恢复);租户后台的「玩家端配色」与 `data-scheme`
    // 已于 2026-09-19 退役(PRD 2026-09-19-player-skin-switcher §3.2)。
    // 不带 `data-mode` = 默认夜间,首帧脚本按玩家手动选过的明亮加上 `data-mode="light"`;`suppressHydrationWarning`
    // 正是给这几个会被首帧脚本改写的根属性用的。
    <html lang="zh-CN" suppressHydrationWarning>
      <body>
        <script dangerouslySetInnerHTML={{ __html: CHROME_INIT }} />
        {/* 站点时区注入(ADR-42 批四):玩家端所有时间按**租户配的时区**显示,
            不是玩家设备的时区 —— 否则同一笔充值玩家与客服看到两个时刻,纠纷没有单一事实。 */}
        <SiteTimeProvider tzOffsetMin={tenant ? tenantTzOffsetMin(tenant) : DEFAULT_TZ_OFFSET_MIN}>
        <div className="au-shell relative min-h-screen" style={{ background: 'var(--au-bg)', color: 'var(--au-ink)' }}>
          <AuroraBackground />
          {/* 常驻吸顶,只有顶栏一行(品牌 + **品类** + 优惠 + 账户区)。不随滚动收起(2026-07-25 用户定)。
              **品类条 2026-08-16 起并进顶栏那一行**(用户定),别在这里再渲染一次(会出现两排厅)。
              原来的第二行中奖跑马灯 2026-09-13 PO 定删除。

              **它住在限宽内容列的外面**(2026-09-20,气质通栏):非玻璃档顶栏要铺满整个浏览器宽度,
              而住在限宽内容列(`--au-col-max`)里的元素只能靠 `100vw` + 负外边距撑出去 —— 那条路会把**垂直滚动条
              那 15px** 一起算进宽度,栏里的内容于是比下方卡片右偏 7.5px(规范「通栏不要写 100vw」那条的另一半)。
              搬到外面之后栏宽天生就是可视区宽,内部再用同一根内容列(`--au-col-max`)对齐,两边严丝合缝。
              玻璃档的观感一个像素不变:上留白由 `.au-head` 自己的 padding 给(见 globals.css),
              与原先内容列 `pt-3` 等值,顶栏到正文的距离仍是内容列的 `pt-3`。 */}
          {/* 电脑端(≥1024px)顶栏:原型 `nav#nav`,fixed 72px(PRD 2026-09-23-pc-nfgg-desktop §3.1)。
              **只在这个 `hidden lg:block` 容器里**,手机永远不显示;下注沉浸页里面是空的,
              `shell.css` 用 `:empty` 把正文的顶部让位归零。旧顶栏(下面的 StickyChrome)在电脑端 `lg:hidden` 但仍挂载 ——
              余额胶囊是「钱变了 → 整页重算」的唯一挂点,卸载掉会让服务端渲染的余额停在旧值。 */}
          <div className="pc-navhost hidden lg:block"><PcNav supportEnabled={!!supportParams} /></div>
          <StickyChrome>
            <TopBar />
          </StickyChrome>
          {/* 内容通栏,全站无侧栏:换厅走顶栏的品类条(2026-07-25 定) */}
          <div className="relative z-10 flex w-full items-start">
            {/* 最小高度要扣掉顶栏那一块,否则短页面的总高 = 顶栏 + 一屏,凭空多出一段可滚动的空白
                (顶栏原来长在这一列里,`min-h-screen` 是连它一起算的)。 */}
            <div className="mx-auto flex w-full max-w-[var(--au-col-max)] min-w-0 flex-col gap-3 px-[var(--au-col-pad)] py-3" style={{ minHeight: 'calc(100vh - var(--au-head-h))' }}>
              {/* 租户停用横幅(批五方案 B):停用后玩家还进得来(为了提现),
                  但下注/充值全被闸拒 —— 不说清楚的话,玩家看到的是"全站到处报错",
                  只会以为平台崩了。服务端直出,零客户端状态;正常租户零输出。 */}
              {tenant?.status === 'SUSPENDED' && (
                <div
                  role="alert"
                  className="rounded-xl px-4 py-3 text-sm font-medium"
                  style={{ background: 'color-mix(in srgb, var(--au-down) 18%, transparent)', color: 'var(--au-ink)', border: '1px solid color-mix(in srgb, var(--au-down) 45%, transparent)' }}
                >
                  本站已停止运营:游戏与充值已关闭,您的余额可正常提现(钱包 → 提现)。
                </div>
              )}
              {/* main 的底部内边距是给底部 Tab 让路的,而下注沉浸页没有底部 Tab ——
                  判据收进 PlayerMain,与顶栏/Tab/页脚共用 isBettingPath 单源 */}
              <PlayerMain>{children}</PlayerMain>
              <AppFooter brandName={brandName} />
            </div>
          </div>
          {/* 电脑端页脚(原型 `<footer>`,通栏);旧页脚在电脑端 `lg:hidden` */}
          <div className="hidden lg:block"><PcFooter brandName={brandName} logoMark={logoMark} cats={pcCats} supportEnabled={!!supportParams} /></div>
          <MobileTabBar />
          {/* 前台换肤面板:所有访客可见(PO 2026-09-19 选 C),下注沉浸页由组件自己隐藏 */}
          <SkinPanel />
          {/* 电脑端右侧竖排控制台(原型 `#dock`):换肤 · 日夜 · 演示(开了演示模式才有)· 回顶 */}
          <div className="hidden lg:block"><PcDock demo={demoSlots.length > 0} /></div>
          {demoSlots.length > 0 && (
            <DemoPanel slots={demoSlots} currentSlot={demoActiveSlot({ tenantConfig: tenant?.config, userId: demoUserId, cookie: cookies().get(DEMO_HOME_COOKIE)?.value })} loggedIn={!!demoUserId} />
          )}
          <WalletModals fiatCurrencies={FIAT_DEPOSIT_CURRENCIES} />
          {/* 手机端的两个通用反馈层(NFGG):轻提示 Toast 与「正在接入」说明弹窗。
              后者是**原型有、系统还没有**的那些入口的统一落点 —— 它只说明,不建单、不扣款、不写账本。 */}
          <MobileFeedbackHosts />
          {/* 电脑端「正在接入」提示(原型 `#toast`);手机仍是上面那个说明弹窗 */}
          <PcToastHost />
          {/* 移动端悬浮球被隐藏,**未登录玩家没有个人中心** —— 登录/注册弹窗是他们在移动端唯一的客服门 */}
          <AuthModal supportEnabled={!!supportParams} brandName={brandName} logoMark={logoMark} />
          {/* 行为 beacon(地基批 3)。挂在**玩家外壳内**:后台与三方 iframe 走上面的
              isBare 分支,天然不埋 —— 后台操作已有审计,iframe 里报的是供应商的页面。 */}
          <TrackBeacon />
          {/* AI 客服悬浮球。与 beacon 同一条边界:后台与三方 iframe 走 isBare 分支,
              天然不注入 —— 客服是给玩家的,不该出现在运营后台或供应商的游戏页里。 */}
          {supportParams && (
            <>
              <SupportWidget origin={supportParams.origin} slug={supportParams.slug} authed={supportAuthed} />
              {/* 手机端的客服门(NFGG 2026-09-21):widget 自带的悬浮球在 <1024px 被摁住
                  (右下角那一格是底部 Tab 的「我的」),这颗停在 Tab 栏上方把门补回来。 */}
              <MobileSupportFab />
              {/* 电脑端 24H 客服钮(原型 `.sup-fab`);widget 自带的球在 ≥1024 被 shell.css 摁住,同一入口不出现两次 */}
              <div className="hidden lg:block"><PcSupFab /></div>
            </>
          )}
        </div>
        </SiteTimeProvider>
      </body>
    </html>
  );
}
