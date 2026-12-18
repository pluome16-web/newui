'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  NfggGiftOutlined, NfggCoinOutlined, NfggCrownOutlined, NfggTaskOutlined,
  NfggDocumentOutlined, NfggBankOutlined, NfggCreditCardOutlined,
  NfggWheelOutlined, NfggDiceOutlined, NfggCalendarOutlined,
} from '@/components/ui/icons';
import {
  visiblePromoTabs, visibleMobilePromoTabs, MOBILE_PROMO_EXTRA_TABS, promoTabBadge, promoTabOf, promoExtraTabOf, promoSubpageOf, rebateDetailHref,
  type PromoTab, type PromoTabKey, type PromoFlags, type PromoBadgeView,
} from './promoRoutes';
import { ArrowLeftOutlined } from '@/components/ui/icons';
import { Modal } from '@/components/ui/Modal';
import { openAuth } from '@/components/AuthModal';
import { CheckinPanel } from '@/app/(promo)/checkin/CheckinPanel';
import { useSiteTime } from './SiteTime';

// 优惠中心外框(PRD `docs/prd/2026-09-11-promo-hub.md` §3.3):
//   · 手机(<1024):「优惠」大标题 + 一行横排标签(吸顶、单行横滑);
//   · 电脑(≥1024):左侧玻璃竖栏(吸顶) + 右侧内容。
// 两端的标签都来自 `promoRoutes.visiblePromoTabs`,不可能列得不一样。
//
// 三条口径,改之前先读:
// ① **只有一个 h1,且是同一个元素** —— 手机在横排上方、电脑在竖栏上方,靠网格换位。
//    写两个 h1 各藏一个的话,「每页恰好一个 h1」的守卫仍然能被骗过,读屏却可能读到两次。
// ② **显隐断点是 `lg`**,与底部 Tab 栏的 `lg:hidden` 同源。各写一个数,中间那段宽度会
//    两套都在或都不在。两套都靠 CSS 显隐、首渲染不读 `window`(水合安全)。
// ③ **手机横排的角标只画圆点**(D-11),金额只进读屏文字:五个短名约 300px、375 屏可用
//    约 343px,挂一个「可领 $12.40」最后的「奖金」就被挤出屏,而玩家看不出那里还有一项。
//
// ── 子页形态(2026-09-12,PRD `2026-09-12-rebate-detail-page.md` §3.2)──────────
// 登记在 `PROMO_SUBPAGES` 里的地址(当前只有 `/rebate/detail`)换一套头:
//   · h1 = **子页自己的标题** + 返回箭头(回父标签那一页),仍然只有一个 h1、仍然在外框里
//     —— 页面自己写 h1 的话就是两个,而守卫④只拦"页面里有 <h1>",拦不住读屏读两次;
//   · **手机不渲染那一行吸顶标签** —— 二级页回一级由返回箭头承担,两个导航挤在顶部
//     会把列表压下去;
//   · **电脑照常渲染左竖栏** —— 桌面每个优惠页都有它,少一页没有会显得"掉出优惠中心了";
//     而桌面进子页只能靠直链,更需要一根回得去的导航。
// 高亮走 `promoTabOf`(子页映射到父标签),标题走 `promoSubpageOf` —— **两条判定刻意分开**。

// 电脑竖栏的图标(PRD 2026-09-23-pc-nfgg-desktop §3.2 第 9 条,原型 `NFGG-PC-优惠中心` 的 `.pnav .ic`)。
// 勘误(2026-09-23,PO 定电脑端严格照原型 · 小图标照原型用 emoji):原来是 NFGG 线性 SVG,改为原型同一组 emoji。
// 「签到」「奖金」两项电脑竖栏不渲染(§-1 第 8 条),所以它们没有竖栏图标。
const DESKTOP_ICONS: Partial<Record<PromoTabKey, string>> = {
  promotions: '🎁',
  rebate: '💧',
  vip: '👑',
  luckywheel: '🎡',
  chohan: '🎲',
  scratch: '🎟️',
};
/** 电脑竖栏里「正在接入」四项的 emoji(原型同款),按标签名取;手机横排仍用 SVG。 */
const DESKTOP_PENDING_ICONS: Record<string, string> = { 任务奖励: '✅', 领取记录: '🧾', 余额宝: '🏦', 信用金: '💳' };

const MOBILE_ICONS: Partial<Record<PromoTabKey, ReactNode>> = {
  promotions: <NfggGiftOutlined />,
  rebate: <NfggCoinOutlined />,
  vip: <NfggCrownOutlined />,
  luckywheel: <NfggWheelOutlined />,
  chohan: <NfggDiceOutlined />,
  scratch: '🎟️',
  tasks: <NfggTaskOutlined />,
  records: <NfggDocumentOutlined />,
  savings: <NfggBankOutlined />,
  credit: <NfggCreditCardOutlined />,
};

/** 原型已预留的四项走独立演示页;领取与资金操作在页内提示接入。 */
// 手机上的小游戏入口位于横向滚动容器末尾。滚动尚有惯性或手指有极小位移时，
// Safari / Chrome 可能取消随后生成的 click，表现为同一个入口偶尔点不动。
// 只为触摸笔和手指补一次“静止轻点”导航；超过阈值的手势仍交给横向滚动。
const PROMO_GAME_TAP_SLOP_PX = 8;

function PromoGameLink({ item }: { item: PromoTab }) {
  const router = useRouter();
  const isStaticPage = item.href.endsWith('.html');
  const touch = useRef<{ pointerId: number; x: number; y: number; moved: boolean } | null>(null);
  const navigatedAt = useRef(0);

  return (
    <Link
      href={item.href}
      prefetch={!isStaticPage}
      draggable={false}
      className="au-seg inline-flex shrink-0 items-center gap-1.5"
      data-outline="true"
      onDragStart={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        if (event.pointerType === 'mouse' || !event.isPrimary) return;
        touch.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
      }}
      onPointerMove={(event) => {
        const start = touch.current;
        if (!start || start.pointerId !== event.pointerId || start.moved) return;
        const dx = event.clientX - start.x;
        const dy = event.clientY - start.y;
        if (dx * dx + dy * dy > PROMO_GAME_TAP_SLOP_PX * PROMO_GAME_TAP_SLOP_PX) start.moved = true;
      }}
      onPointerCancel={() => { touch.current = null; }}
      onPointerUp={(event) => {
        const start = touch.current;
        touch.current = null;
        if (!start || start.pointerId !== event.pointerId || start.moved) return;
        const dx = event.clientX - start.x;
        const dy = event.clientY - start.y;
        if (dx * dx + dy * dy > PROMO_GAME_TAP_SLOP_PX * PROMO_GAME_TAP_SLOP_PX) return;
        // 原生 click 可能被滚动容器吞掉，所以在 pointerup 直接导航。
        // 若浏览器仍派发 click，下面按时间戳拦住第二次跳转。
        navigatedAt.current = Date.now();
        if (isStaticPage) window.location.assign(item.href);
        else router.push(item.href);
      }}
      onClick={(event) => {
        if (Date.now() - navigatedAt.current < 800) {
          event.preventDefault();
          return;
        }
        if (isStaticPage) {
          event.preventDefault();
          window.location.assign(item.href);
        }
      }}
    >
      <span className="nfgg-promo-tab-icon" aria-hidden>{MOBILE_ICONS[item.key]}</span>{item.label}
    </Link>
  );
}

export function PromoShell({ flags, badges, loggedIn, children }: {
  flags: PromoFlags;
  /** null = 未登录或角标取不到:一律不挂角标,页面照常。 */
  badges: PromoBadgeView | null;
  loggedIn: boolean;
  children: ReactNode;
}) {
  const pathname = usePathname() ?? '';
  const tabs = visiblePromoTabs(flags);
  const mobileTabs = visibleMobilePromoTabs(flags);
  const current = promoTabOf(pathname) ?? promoExtraTabOf(pathname);
  const sub = promoSubpageOf(pathname);
  const heading = sub?.label ?? (MOBILE_PROMO_EXTRA_TABS.some((item) => item.key === current?.key) ? current?.label : null);
  const siteTime = useSiteTime();

  return (
    // `lg:grid-rows-[auto_1fr]` 是承重的:右侧内容跨两行,不钉住的话网格会把内容的高度
    // 也摊给第一行,「优惠」标题下面空出一大截、竖栏被推到半屏以下(2026-09-11 实机撞到)。
    // 竖栏 232px:标签与角标都不许换行(`shrink-0 whitespace-nowrap`),所以这一栏要放得下
    // 最长的一句角标(「锁定 $10,000.00」约 231px)。原来的 208px 连「可领 $557.01」都放不下,
    // 弹性布局就把「返水」和角标各自挤成两行(2026-09-19 用户实机)。
    // ⚠️ 设计稿那一版写的是 208px —— **不要照抄**,那正是被实机推翻过的那个数。
    // 电脑端(2026-09-23 PC 改版,原型 `NFGG-PC-优惠中心`):竖栏占左列、跨两行;右列上面是标题行
    // (h1 + 说明 + 签到按钮),下面是内容。手机端这几个 `lg:` 位置类不生效,DOM 顺序一个没动。
    <div data-subpage={sub ? 'true' : 'false'} className="nfgg-promo-shell pc-pshell flex w-full flex-col gap-3 lg:grid lg:grid-cols-[232px_minmax(0,1fr)] lg:grid-rows-[auto_1fr] lg:items-start lg:gap-x-4 lg:gap-y-4">
      {/* **只有一个 `<h1>` 字面量**,两种形态共用它。
          写成 `sub ? <h1>…</h1> : <h1>…</h1>` 也能只渲染一个,但守卫数的是源码里的
          `<h1` 个数 —— 而它数得对:两个分支各藏一个 h1 的写法,下一个人一改就会两个都渲染出来。
          这里让"只有一个 h1"成为**结构事实**,而不是靠三元记着。 */}
      <div className="nfgg-promo-head pc-ph1 flex min-w-0 items-center gap-1.5 px-1 lg:col-start-2 lg:row-start-1">
        {sub && (
          // 返回是导航,钉在最左(个人中心页头定下的规矩:窄屏上返回箭头必须在最左)。
          // **`lg:hidden` 与个人中心同一个口径**:桌面左竖栏一直在,点「返水」就回去了,
          // 再放一个箭头就是同一个入口一屏两处。图标也用同一个,别换。
          <Link
            href={current?.href ?? '/promotions'}
            aria-label={`返回${current?.label ?? '优惠'}`}
            className="au-icon-btn shrink-0 lg:hidden"
          >
            <ArrowLeftOutlined />
          </Link>
        )}
        {!sub && <Link href="/" aria-label="返回首页" className="au-icon-btn shrink-0 lg:hidden"><ArrowLeftOutlined /></Link>}
        <div className="min-w-0 flex-1">
          <h1 className="min-w-0 truncate text-2xl font-extrabold tracking-tight" style={{ color: 'var(--au-ink)' }}>
            {sub ? heading : <><span className="lg:hidden">{heading ?? '优惠中心'}</span><span className="hidden lg:inline">优惠中心</span>{current && <span className="sr-only"> · {current.label}</span>}</>}
          </h1>
          {sub?.subtitle && <p className="nfgg-promo-subtitle lg:hidden">{sub.subtitle} · 站点时间 {siteTime.tzLabel}</p>}
          {!sub && <p className="nfgg-promo-subtitle lg:hidden">活动 · 返水 · VIP · 任务</p>}
          {/* 电脑标题下那一行(原型 `.ph1 p` / `.subhead p`)。各页自己的说明行(`PromoIntro`)电脑端不再渲染。 */}
          <p className="pc-ph1-sub hidden lg:block">{sub ? sub.desktopSubtitle ?? sub.subtitle : '活动 · 返水 · VIP · 任务'}</p>
        </div>
        {!sub && flags.checkinEnabled && (
          <MobileCheckinEntry loggedIn={loggedIn} available={badges?.checkinAvailable === true} active={current?.key === 'checkin'} />
        )}
      </div>
      {/* 手机的吸顶标签行:子页不渲染(返回箭头已经承担了回一级)。电脑竖栏两种形态都在。 */}
      {!sub && <PromoTabRow tabs={mobileTabs} games={visiblePromoTabs(flags).filter((tab) => tab.leaves)} badges={badges} current={current} />}
      <PromoRail tabs={tabs} badges={badges} current={current} detailActive={sub?.href === '/rebate/detail'} />
      <div className="pc-pmain min-w-0 lg:col-start-2 lg:row-start-2">{children}</div>
    </div>
  );
}

// 签到入口:手机是标题右侧圆钮,电脑是标题行右侧那颗「签到」按钮(原型 `.ck-entry`)。
// 两颗按钮打开的是**同一个弹窗、同一个 `CheckinPanel`**(PRD 2026-09-23 §-1 第 8 条),按 CSS 显隐分屏宽,不读 `window`。
// `active`:电脑端在 `/checkin` 直链上,竖栏里没有「签到」一项,由这颗按钮承担「当前在签到」的高亮。
function MobileCheckinEntry({ loggedIn, available, active = false }: { loggedIn: boolean; available: boolean; active?: boolean }) {
  const [open, setOpen] = useState(false);
  const activate = () => {
    if (!loggedIn) {
      openAuth('login');
      return;
    }
    setOpen(true);
  };
  return (
    <>
      <button type="button" className="nfgg-promo-checkin lg:hidden" onClick={activate} aria-label={available ? '每日签到，今天可领取' : '每日签到'}>
        <span className="nfgg-promo-checkin-orb"><NfggCalendarOutlined />{available && <i aria-hidden>!</i>}</span>
        <span>签到</span>
      </button>
      <button type="button" className="pc-ck-entry hidden lg:inline-flex" data-active={active || undefined} onClick={activate} aria-label={available ? '每日签到,今天可领取' : '每日签到'}>
        📅 签到{available && <i aria-hidden>!</i>}
      </button>
      {/* 宽度:手机 330(原型短动作框),电脑 560(原型签到弹窗)。`pc-ckmodal` 只是电脑端样式的挂点,手机没有任何规则读它。 */}
      <Modal open={open} onClose={() => setOpen(false)} title="每日签到" maxWidth="max-w-[330px] lg:max-w-[560px] pc-ckmodal" centered hideHeader>
        <CheckinPanel compact onClose={() => setOpen(false)} />
      </Modal>
    </>
  );
}

/** 手机:按 NFGG 原型单行横滑；签到与奖金各有独立真实入口，不占标签位。 */
function PromoTabRow({ tabs, games, badges, current }: { tabs: PromoTab[]; games: PromoTab[]; badges: PromoBadgeView | null; current: PromoTab | null }) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  // NFGG 手机把「我的奖金」并进 VIP；保留 /bonus 地址，但标签归属显示为 VIP。
  const activeKey = current?.key === 'bonus' ? 'vip' : current?.key;

  useEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    // 当前标签滚进可见区:直链 `/bonus` 在 320 屏上「奖金」本来就在屏外。
    // 用 instant,不走 `.au-chiprow` 的平滑滚动 —— 进页那一下不需要动画,也省掉减弱动效的分支。
    const active = row.querySelector<HTMLElement>('[data-active="true"]');
    if (active) {
      const right = active.offsetLeft + active.offsetWidth;
      if (right > row.scrollLeft + row.clientWidth) row.scrollTo({ left: right - row.clientWidth + 8, behavior: 'instant' as ScrollBehavior });
      else if (active.offsetLeft < row.scrollLeft) row.scrollTo({ left: Math.max(0, active.offsetLeft - 8), behavior: 'instant' as ScrollBehavior });
    }
    // 右缘渐隐只在真的还能往右滑时挂(frontend-aurora:无条件挂会把最后一项虚化成"没做完")。
    const measure = () => setMore(row.scrollWidth - row.clientWidth - row.scrollLeft > 1);
    measure();
    row.addEventListener('scroll', measure, { passive: true });
    const ro = new ResizeObserver(measure);
    ro.observe(row);
    return () => { row.removeEventListener('scroll', measure); ro.disconnect(); };
  }, [current]);

  return (
    <nav aria-label="优惠" className="nfgg-promo-tabs lg:hidden">
      <div ref={rowRef} className="au-chiprow relative" data-more={more}>
          {tabs.map((t) => {
            const b = promoTabBadge(t.key, badges);
            return (
              // 高亮按 `promoTabOf` 的结果,不是 `pathname === t.href` —— 子页要让父标签亮。
              <Link key={t.href} href={t.href} className="au-seg inline-flex items-center gap-1.5" data-active={activeKey === t.key}>
                <span className="nfgg-promo-tab-icon" aria-hidden>{MOBILE_ICONS[t.key]}</span>
                {t.label}
                {b && (
                  <>
                    <span aria-hidden className="h-1.5 w-1.5 rounded-full" style={{ background: b.tone === 'accent' ? 'var(--au-tag)' : 'var(--au-sub)' }} />
                    <span className="sr-only">{b.text}</span>
                  </>
                )}
              </Link>
            );
          })}
          {MOBILE_PROMO_EXTRA_TABS.map((item) => (
            <Link key={item.href} href={item.href} className="au-seg inline-flex shrink-0 items-center gap-1.5" data-outline="true" data-active={current?.key === item.key}>
              <span className="nfgg-promo-tab-icon" aria-hidden>{MOBILE_ICONS[item.key]}</span>{item.label}
            </Link>
          ))}
          {games.length > 0 && <i aria-hidden className="nfgg-promo-tab-sep" />}
          {games.map((item) => (
            <PromoGameLink key={item.href} item={item} />
          ))}
      </div>
    </nav>
  );
}

/**
 * 电脑:左侧竖栏(2026-09-23 PC 改版,原型 `NFGG-PC-优惠中心` 的 `.pnav`,PRD §3.2 第 9 条)。
 *   活动 · 返水(下挂 └ 返水明细)· VIP · 任务奖励 · 领取记录 · 余额宝 · 信用金 ‖ 幸运转盘↗ · 猜单双↗ · 福利刮刮乐↗
 *   · 「签到」「奖金」**不进竖栏**(§-1 第 8 条):签到 = 标题行按钮 + 弹窗,奖金并进 VIP 页「我的奖金」;
 *     两个地址照常能打开 —— `/bonus` 让「VIP」亮,`/checkin` 竖栏不亮、由标题行的签到按钮亮;
 *   · 任务奖励 / 领取记录 / 余额宝 / 信用金 = 原型演示页,操作按钮才提示正在接入;
 *   · 幸运转盘、猜单双跟租户开关走;刮刮乐是始终可见的静态演示页。
 */
function PromoRail({ tabs, badges, current, detailActive }: { tabs: PromoTab[]; badges: PromoBadgeView | null; current: PromoTab | null; detailActive: boolean }) {
  // 奖金并进了 VIP:`/bonus` 直链上让「VIP」亮(与手机横排同一个口径)。
  const activeKey = current?.key === 'bonus' ? 'vip' : current?.key;
  const games = tabs.filter((t) => t.leaves);
  // 奖金锁定额挂在「VIP」那一项上(奖金并进了 VIP),文案与手机 / 原来的「奖金」角标同一份。
  const vipBadge = promoTabBadge('bonus', badges);
  return (
    // 吸顶偏移 = 桌面吸顶 chrome(顶栏 + 间距)的高度,读 `--au-head-h`(不写死,切气质会变)。
    <nav aria-label="优惠" className="pc-pnav hidden flex-col lg:sticky lg:col-start-1 lg:row-span-2 lg:row-start-1 lg:flex lg:self-start lg:top-[calc(var(--au-head-h)+15px)]">
      <div className="pc-pnav-head">优惠中心<small>本站开放的福利都在这里</small></div>
      {tabs.map((t) => {
        if (t.leaves || t.key === 'checkin' || t.key === 'bonus') return null;
        const b = t.key === 'vip' ? null : promoTabBadge(t.key, badges);
        return (
          <span key={t.href} className="contents">
            <Link href={t.href} className="pc-pnav-item" data-active={activeKey === t.key && !detailActive}>
              <span className="pc-pnav-ic" aria-hidden>{DESKTOP_ICONS[t.key]}</span>
              <span className="shrink-0 whitespace-nowrap">{t.label}</span>
              {b && <span className="pc-pnav-bd">{b.text}</span>}
              {t.key === 'vip' && vipBadge && <span className="pc-pnav-lv">{vipBadge.text}</span>}
            </Link>
            {t.key === 'rebate' && (
              <Link href={rebateDetailHref()} className="pc-pnav-item pc-pnav-sub" data-active={detailActive}>└ 返水明细</Link>
            )}
          </span>
        );
      })}
      {MOBILE_PROMO_EXTRA_TABS.map((item) => (
        <Link key={item.href} href={item.href} className="pc-pnav-item" data-active={activeKey === item.key}>
          <span className="pc-pnav-ic" aria-hidden>{DESKTOP_PENDING_ICONS[item.label]}</span>
          <span className="shrink-0 whitespace-nowrap">{item.label}</span>
          {item.key === 'tasks' && <span className="pc-pnav-bd">3</span>}
        </Link>
      ))}
      {games.length > 0 && <div className="pc-pnav-div" aria-hidden />}
      {games.map((t) => (
        t.href.endsWith('.html') ? <a key={t.href} href={t.href} className="pc-pnav-item">
          <span className="pc-pnav-ic" aria-hidden>{DESKTOP_ICONS[t.key]}</span>
          <span className="shrink-0 whitespace-nowrap">{t.label}</span>
          <span className="pc-pnav-lv" aria-hidden>↗</span>
        </a> : <Link key={t.href} href={t.href} className="pc-pnav-item">
          <span className="pc-pnav-ic" aria-hidden>{DESKTOP_ICONS[t.key]}</span>
          <span className="shrink-0 whitespace-nowrap">{t.label}</span>
          <span className="pc-pnav-lv" aria-hidden>↗</span>
        </Link>
      ))}
    </nav>
  );
}

/** 优惠中心各页顶部那一行说明(原来是个人中心页头的副标题)。大标题在外框,页面不再各写 h1。 */
// 电脑端(2026-09-23 PC 改版)不渲染:原型的说明只有外框标题下那一行(`pc-ph1-sub`)。
export function PromoIntro({ subtitle }: { subtitle: string }) {
  return <p className="nfgg-promo-intro px-1 text-sm lg:hidden" style={{ color: 'var(--au-sub)' }}>{subtitle}</p>;
}
