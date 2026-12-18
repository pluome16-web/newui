// 优惠中心的**唯一导航表**,以及「哪些地址属于优惠中心」的唯一判定
//(PRD `docs/prd/2026-09-11-promo-hub.md` §3)。
//
// 与个人中心的 `memberRoutes` 同一个模式,但**刻意不共用一张表**:两个外壳的菜单、
// 返回箭头、顶栏隐藏规则都不一样,塞进一张表只会让两边各长一堆「如果是优惠中心就……」。
//
// 这一份是**纯数据 + 纯函数**(无 JSX、无 IO),守卫可以直接喂真实开关跑它;
// 图标与渲染在 `PromoNav.tsx`。桌面竖栏与移动横排都从这里取,两端不可能列得不一样。

export type PromoTabKey = 'promotions' | 'checkin' | 'rebate' | 'vip' | 'bonus' | 'luckywheel' | 'chohan' | 'scratch' | 'tasks' | 'records' | 'savings' | 'credit';

export interface PromoTab {
  key: PromoTabKey;
  href: string;
  label: string;
  /**
   * **点了就离开优惠中心**(营销小游戏:直达沉浸的游戏页,不在 `(promo)` 外壳里)。
   * 这类标签不进 `PROMO_PATHS`,也永远不会是「当前标签」—— 游戏页是沉浸页,
   * 进去之后顶栏、底部 Tab、优惠中心外壳都不渲染;算进优惠中心的话会被当成优惠页去隐藏顶栏 / 点亮「优惠」。
   */
  leaves?: true;
}

/** 顺序即展示顺序:活动 · 签到 · 返水 · VIP · 奖金 · 幸运转盘 · 猜单双 · 福利刮刮乐。标签用短名(§3.2)。
 *  两款营销小游戏 2026-09-19 加(PO 当日定:从「小游戏」列表页拉出来做一级导航,点击直达游戏;
 *  PRD `2026-09-19-minigames-wheel-chohan` §3.4 勘误)。375 屏七项一行放不下,靠 `.au-chiprow` 横滑 + 当前项滚入视口兜底。
 *  真实游戏页地址长在 `minigameConfig` 的游戏码上;刮刮乐是独立静态演示页。 */
export const PROMO_TABS: readonly PromoTab[] = [
  { key: 'promotions', href: '/promotions', label: '活动' },
  { key: 'checkin', href: '/checkin', label: '签到' },
  { key: 'rebate', href: '/rebate', label: '返水' },
  { key: 'vip', href: '/vip', label: 'VIP' },
  { key: 'bonus', href: '/bonus', label: '奖金' },
  { key: 'luckywheel', href: '/minigames/luckywheel', label: '幸运转盘', leaves: true },
  { key: 'chohan', href: '/minigames/chohan', label: '猜单双', leaves: true },
  { key: 'scratch', href: '/welfare-scratch.html', label: '福利刮刮乐', leaves: true },
];

/**
 * **不占标签位的子页**(2026-09-12,PRD `2026-09-12-rebate-detail-page.md`)。
 * 与个人中心 `memberRoutes` 的 `EXTRA` 同一个模式,只是这里还要记住**它属于哪个标签** ——
 * 底部 Tab 与顶栏要按父标签高亮,否则玩家在子页上会看到五个标签一个都不亮。
 */
export interface PromoSubpage {
  href: string;
  /** 子页自己的标题(外框的 h1 用它,不是「优惠 · X」)。 */
  label: string;
  /** 手机子页标题下的解释。时区由外框按租户实时补上,不在路由表里写死。 */
  subtitle?: string;
  /** 电脑端标题下那一行(2026-09-23 PC 改版,原型 `.subhead p`)。只是展示文案,没有就回落 `subtitle`。 */
  desktopSubtitle?: string;
  parent: PromoTabKey;
}

export const PROMO_SUBPAGES: readonly PromoSubpage[] = [
  { href: '/rebate/detail', label: '返水明细', subtitle: '每一笔返水的来处', desktopSubtitle: '按天查看每笔返水与领取记录。实时返水逐笔计提,日结返水按日汇总;领取后入可用余额。', parent: 'rebate' },
];

/** NFGG 手机端原型入口。四项目前只有演示数据，不代表真实账户或可领取金额。 */
export const MOBILE_PROMO_EXTRA_TABS: readonly PromoTab[] = [
  { key: 'tasks', href: '/tasks', label: '任务奖励' },
  { key: 'records', href: '/records', label: '领取记录' },
  { key: 'savings', href: '/savings', label: '余额宝' },
  { key: 'credit', href: '/credit', label: '信用金' },
];

/** 返水明细页的地址(可带场馆筛选)。**只许在这里拼** —— 地址是对外资产。 */
export function rebateDetailHref(venueKey?: string | null): string {
  return venueKey ? `/rebate/detail?venue=${encodeURIComponent(venueKey)}` : '/rebate/detail';
}

/** 由两张表推出,不手抄 —— 加一项,底部 Tab 高亮 / 顶栏高亮 / 顶栏隐藏自动跟上。 */
export const PROMO_PATHS: ReadonlySet<string> = new Set([
  ...PROMO_TABS.filter((t) => !t.leaves).map((t) => t.href),
  ...PROMO_SUBPAGES.map((s) => s.href),
  ...MOBILE_PROMO_EXTRA_TABS.map((t) => t.href),
]);

/** 精确匹配:子页要**显式登记**进 `PROMO_SUBPAGES`,不靠前缀匹配 ——
 *  前缀匹配会误伤将来同名开头的地址(比如另起一个 `/rebate-rules`)。 */
export function isPromoPath(pathname: string): boolean {
  return PROMO_PATHS.has(pathname);
}

/**
 * 这个地址该让**哪个标签**亮。子页映射到它的父标签。
 *
 * ⚠️ **这个函数只喂「高亮」,不喂 h1** —— 子页的标题走 `promoSubpageOf`。
 * 合成一个的形态是「标签高亮对了、标题说错了」(或者反过来):在 `/rebate/detail` 上
 * h1 会写成「优惠 · 返水」,而那一页的标题应该是「返水明细」。守卫两条分开钉。
 */
export function promoTabOf(pathname: string): PromoTab | null {
  const own = PROMO_TABS.find((t) => !t.leaves && t.href === pathname);
  if (own) return own;
  const sub = PROMO_SUBPAGES.find((s) => s.href === pathname);
  return sub ? PROMO_TABS.find((t) => t.key === sub.parent) ?? null : null;
}

/** 这个地址是不是子页(是的话:外框换标题 + 返回箭头,手机不渲染标签行)。 */
export function promoSubpageOf(pathname: string): PromoSubpage | null {
  return PROMO_SUBPAGES.find((s) => s.href === pathname) ?? null;
}

/** 手机演示页沿用优惠中心外壳和当前标签高亮。 */
export function promoExtraTabOf(pathname: string): PromoTab | null {
  return MOBILE_PROMO_EXTRA_TABS.find((t) => t.href === pathname) ?? null;
}

export interface PromoFlags {
  checkinEnabled: boolean;
  vipEnabled: boolean;
  /** 两款营销小游戏各自的开关(`minigameConfig.minigameEnabled`)。关哪款,哪款的标签整项消失。 */
  luckywheelEnabled: boolean;
  chohanEnabled: boolean;
}

/**
 * 按租户开关过滤后的标签。关掉的功能**整项消失**(PRD §3.5):留一个点进去写着
 * 「暂未开放」的标签比没有更糟。直链地址仍然有兜底页,那是另一回事(地址是资产)。
 *
 * 返水不在这里过滤:它的开关只停计提,已经挣到的照常能领(T07 / 审计 #4)。
 */
export function visiblePromoTabs(f: PromoFlags): PromoTab[] {
  return PROMO_TABS.filter((t) =>
    (t.key !== 'checkin' || f.checkinEnabled) && (t.key !== 'vip' || f.vipEnabled) && (t.key !== 'luckywheel' || f.luckywheelEnabled) && (t.key !== 'chohan' || f.chohanEnabled));
}

/**
 * NFGG 手机优惠中心只把三项真实内容放进横向标签:活动 / 返水 / VIP。
 * 签到由标题右侧的圆形入口承接,奖金从 VIP 区域进入;两个旧地址仍然有效。
 * 电脑仍调用 `visiblePromoTabs`,继续显示原五标签。
 */
export function visibleMobilePromoTabs(f: PromoFlags): PromoTab[] {
  return visiblePromoTabs(f).filter((t) => t.key === 'promotions' || t.key === 'rebate' || t.key === 'vip');
}

/** 标签角标用到的三个数,由服务端从 `memberBadges` 取好并格式化;这里不算任何口径。 */
export interface PromoBadgeView {
  checkinAvailable: boolean;
  /** 已格式化的美元;未达最低领取门槛时为 null(`memberBadges` 已按门槛归零)。 */
  rebateClaimable: string | null;
  lockedBonus: string | null;
}

export interface PromoBadge {
  text: string;
  tone: 'accent' | 'muted';
}

/** 某个标签此刻该挂哪句角标。没登录(`b` 为 null)或没数时一律不挂。 */
export function promoTabBadge(key: PromoTabKey, b: PromoBadgeView | null): PromoBadge | null {
  if (!b) return null;
  if (key === 'checkin' && b.checkinAvailable) return { text: '今日可签', tone: 'accent' };
  if (key === 'rebate' && b.rebateClaimable) return { text: `可领 ${b.rebateClaimable}`, tone: 'accent' };
  if (key === 'bonus' && b.lockedBonus) return { text: `锁定 ${b.lockedBonus}`, tone: 'muted' };
  return null;
}
