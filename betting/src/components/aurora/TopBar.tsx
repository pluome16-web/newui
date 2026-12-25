import Link from 'next/link';
import { AuthButtons, MobileAuthButton } from '@/components/AuthButtons';
import { getUserEvenIfSiteSuspended } from '@/lib/auth';
import { resolveTenant, tenantBrandName, tenantLogoUrls } from '@/lib/tenant';
import { getUserBalances } from '@/lib/ledger';
import { fromMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { CategoryBar } from './CategoryBar';
import { ThemeToggle } from './ThemeToggle';
import { BalanceCapsule } from './BalanceCapsule';
import { WalletActions } from './WalletActions';
import { UserMenu } from './UserMenu';
import { referralEntryVisible } from '@/lib/referralConfig';
import { NotificationBell } from '@/components/NotificationBell';

// 顶栏**行一**(吸顶,任何滚动位置都在)。**2026-08-16 起品类条并进本行**(用户定):
//   品牌 · 品类(可横滑) · 优惠 · 余额 · 存款 · 消息 · 昼夜 · 头像
//   (「优惠」2026-08-16 曾改名「活动」,2026-09-11 改回,它现在进优惠中心)
//
// 并进来之后这一行是**全站唯一一条会被内容撑爆的横排**,两条口径写在这里,别绕开:
// ① **弹性中段只有品类那一段**(`CategoryBarClient` 的 `<nav>`,`flex-1` + 横滑),
//    品牌、优惠、账户区一律 `shrink-0`。租户上架的厅可以很多,让厅去滚,
//    别让「优惠」或余额被挤掉 —— 2026-08-15 实测过挤掉的样子:当时那个「优惠」两个字
//    被 `overflow:hidden` 静默裁成一个「优」,没有任何报错。
// ② **账户区登录后会从约 170px 涨到约 350px**(余额 126 + 存款 70 + 消息 36 + 昼夜 36 + 头像 32,
//    1280 实测)。所以量宽度必须按**登录态**量,未登录时看着宽敞不算数。
//
// 品牌两个 logo 槽**都有消费者**:桌面用宽 logo(未配置回退品牌名),
// 移动用方形标记(未配置回退品牌名首字母)。少一个消费者,后台那个上传口
// 就变成"能配但没人读"的死配置面。
//
// 宽度预算:**顶栏没有搜索入口**(2026-08-16 用户定,两端都删)——
// 腾出来的约 40px 正好抵掉同一批把导航字号提到 16px 的开销。
// ⚠️ **勘误(2026-09-03):搜索已经回来了,但没有回到这里。** 用户当日拍板入口只放在
// 游戏厅页内(`HallBrowser` 网格上方那行输入框);它直接改组件自己的 state、不发
// `lobby:search`,所以那条事件**仍然零发射方**(`test/playerNav.test.ts` 钉着)。
// 想把搜索放进顶栏之前先答两件事:它与厅内那个会不会在同一屏出现两次 · 这 40px 从哪儿出
// (账户区登录后约 350px,而品类段是这一行唯一的弹性段)。
// 其余:昼夜(lg+,移动端收进 UserMenu)、品类与优惠(lg+,移动端走底部 Tab 的「游戏」「优惠」)。
// 取款不在顶栏(2026-07-26 用户定移出,门在 /wallet 与底部 Tab)。
export async function TopBar() {
  const [user, tenant] = await Promise.all([getUserEvenIfSiteSuspended(), resolveTenant()]);
  const brandName = tenantBrandName(tenant);
  const logos = tenantLogoUrls(tenant);
  const displayName = user?.displayName || user?.username || '';

  let primaryBalance = '0';
  if (user) {
    const balances = await getUserBalances(user.id, user.tenantId);
    const match = balances.find((b) => b.currency === ACCOUNT_CURRENCY) ?? balances[0];
    if (match) primaryBalance = fromMinorUnits(match.balance, match.currency);
  }

  return (
    // relative:UserMenu 的头像下拉是绝对定位,挂在本行内部
    // ⚠️ `z-40` 是承重的,别当成装饰删掉:头像下拉挂在本行内部,而**毛玻璃
    // (backdrop-filter)会让元素自成层叠上下文** —— 下拉自己的 z-50 只在本行内部有效,
    // 对外整行只是吸顶容器里的一个块。三行都是毛玻璃且原本都没写 z,同层里 DOM 靠后的赢,
    // 于是行二(品类并进来之前)与行三跑马灯稳稳压在下拉上面(2026-07-26 用户实拍)。
    // 品类并进本行(08-16)、跑马灯删除(09-13)之后,吸顶容器里暂时只剩本行,`z-40` 眼下没有兄弟要压;
    // 仍然保留:吸顶容器再加回任何一行(公告条 / 签到条),不写它就会原样复发。
    // 判据:**浮层能不能盖住别人,看的是它祖先里最近那个层叠上下文的层级,不是它自己的 z。**
    <header className="au-topbar glass relative z-40 flex items-center gap-2 rounded-pill py-2 pl-3 pr-2 sm:gap-2.5 sm:pl-4">
      <Link href="/" title={brandName} className="flex min-w-0 shrink-0 items-center gap-[7px]">
        {/* 移动:方形标记 + 品牌名(NFGG 2026-09-21) */}
        <span className="lg:hidden">
          {logos.mark ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={logos.mark} alt={brandName} className="nfgg-brand-mark object-contain" />
          ) : (
            <span className="au-mark nfgg-brand-mark">{brandName.slice(0, 1).toUpperCase()}</span>
          )}
        </span>
        {/* 品牌字号牌(手机,NFGG 设计稿 `.brand-t` / `.brand-s`):品牌名 + 一行 8px 的「GAMING」。
            勘误(2026-09-22):这里一度按 2026-09-18 的 12px 字号下限把副行整行删掉并交底,
            PO 当面推翻(「一切按照昨天和今天新的来」)—— 已按设计稿加回,下限同步降到 10px,
            8px 这一条在 `test/playerFontScale.test.ts` 逐条登记。
            尺寸全在基元里,不写在这里的工具类上(页面禁止私有样式类)。 */}
        <span className="min-w-0 lg:hidden">
          <span className="nfgg-brand-name">{brandName}</span>
          <span className="nfgg-brand-sub">GAMING</span>
        </span>
        {/* 桌面:宽 logo */}
        <span className="hidden lg:inline-flex">
          {logos.wide ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={logos.wide} alt={brandName} className="h-8 max-w-[140px] object-contain" />
          ) : (
            <b className="text-base font-black tracking-wide" style={{ color: 'var(--au-ink)' }}>{brandName}</b>
          )}
        </span>
      </Link>

      {/* 品类 + 活动(`lg+` 才渲染,见 CategoryBarClient)。这一段自带 `flex-1`,
          所以桌面端不需要额外的撑开块。 */}
      <CategoryBar />

      {/* 撑开块只在 `lg` 以下需要:那时品类整段不渲染,没有它账户区会贴着品牌。
          桌面端必须让位 —— 留着的话它会和品类那段平分剩余宽度,凭空吃掉半排厅。 */}
      <div className="flex-1 lg:hidden" />

      {user ? (
        <>
          {/* ⚠️ `hidden lg:contents` 不是 `lg:hidden` —— 手机上这两个要**挂载但不显示**。
              `BalanceCapsule` 是全站**唯一**知道「钱真的变了」的地方,变了它会 `router.refresh()`
              让所有服务端渲染出来的余额跟着重算(2026-09-01 那条实机教训:顶栏 $340、页面 $140)。
              NFGG 手机顶栏没有余额胶囊,但余额卡 / 会员卡那些服务端数字仍然要跟着变 ——
              所以这里用 `display:none` 藏起来,组件照常挂载、事件照常监听。整个卸载掉的话,
              手机端签到 / 领取 / 充值之后页面上的数字会停在旧值,而且没有任何报错。 */}
          <div className="hidden lg:contents">
            <BalanceCapsule initial={primaryBalance} />
            <WalletActions />
          </div>
          {/* 手机:铃铛 · 昼夜 · 头像三颗圆钮(NFGG 2026-09-21 设计稿 `topbarHtml`);桌面:铃铛 + 头像 */}
          <NotificationBell />
          <span className="lg:hidden"><ThemeToggle /></span>
          <UserMenu initial={displayName.slice(0, 1).toUpperCase()} username={displayName} avatarUrl={user.avatarUrl}
            showReferral={referralEntryVisible(tenant)} />
        </>
      ) : (
        <>
          {/* 桌面顶栏没有昼夜按钮(PO 2026-09-20 定删):桌面切明暗走全站换肤面板(所有访客可见);手机未登录访客保留这颗 */}
          <span className="lg:hidden"><ThemeToggle /></span>
          {/* 手机未登录:一颗渐变「登录 / 注册」(NFGG 设计稿 `btn-login`);桌面仍是两颗 */}
          <span className="lg:hidden"><MobileAuthButton /></span>
          <span className="hidden lg:contents"><AuthButtons size="sm" /></span>
        </>
      )}
    </header>
  );
}
