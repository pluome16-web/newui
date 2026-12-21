import 'server-only';
import type { Tenant, User } from '@prisma/client';
import { homeCatalog } from './gameBrowse';
import { hotGameCodes } from './homeHot';
import { recentGames } from './recentGames';
import { loadVendorOverrides, loadTenantVendorImages } from './gameVendors';
import { loadCategoryMaps, categoryKeysById } from './gameCategories';
import { getEnabledBanners } from './banners';
import { listPlayerPromotions } from './promoPlayer';
import { getUserBalance } from './ledger';
import { fromMinorUnits, formatUsd, formatUsdCents, ACCOUNT_CURRENCY } from './money';
import { rebateDateKey } from './rebate';
import { rebateDayTotal } from './rebateDetailFeed';
import { rebateOverview } from './rebateClaim';
import { getCheckinStatus } from './checkin';
import { tenantTzOffsetMin } from './tenant';
import { listPublishedAnnouncements } from './notifications';
import { isSupportEnabled } from './supportIntegration';
import { rebateEnabledOf } from './rebateVenueSpec';
import { referralEntryVisible } from './referralConfig';
import { prisma } from './prisma';
import { loadLotteryConfig, currentDraw, nextScheduledDraw, recentSettled, pendingResultDraw } from './lottery';
import { historyForPlayer } from './lotteryHistory';
import { playerRecentDraws, mergeRecentWithHistory } from './lotteryPlayerSpec';
import { drawDateOrFallback } from './lotteryConfig';
import { demoHomeVariant, type DemoHomeVariant } from './demoModeConfig';
import type { BannerSlide } from '@/components/lobby/BannerCarousel';
import {
  buildHomeFloors, guestHeadline, categoryCards, hallsSummary, balanceCells,
  type HomeFloors, type GuestHeadline, type HomeAccount, type HomeCategoryCard, type HomeHalls,
  type HomeCell, type HomeClaim, type HomeNotice, type HomeFloorGame, type HomeLottery,
} from './homePageSpec';

// 首页的**服务端聚合读侧**(2026-09-20 亚洲版首页,PRD `docs/prd/2026-09-20-asia-home.md`)。
//
// ── 这一层只做三件事 ────────────────────────────────────────────────────────
// ① 把各功能**现成的读侧**并发取回来(楼层 / Banner / 活动(只给未登录欢迎卡) / 余额(只给手机余额卡) / 公告);
//    勘误(2026-09-20 PO 定):宫格 / 领优惠 / 返水·VIP 卡 / 待领行 / 开奖卡(含上期号码)全部删除后,
//    签到 / 小游戏 / 角标 / 上期开奖 / 六合彩的读侧**不再由首页取**(没有消费方就不取);
//    晚上照参考截图又加回三块**新设计**(手机余额卡 / 分类卡片 / 四个按钮),各自的读侧见下。
//    勘误(2026-09-23,演示面板 PRD §11):六合彩读侧**只在演示「开奖版」下**重新由首页取(`loadLottery`),正常玩家首页仍不取。
// ② 交给纯层 `homePageSpec` 判定;
// ③ 收成一份**可序列化**的 `HomeData`(金额已格式化成字符串、时刻是 ISO 串 —— BigInt / Date 过不了服务端 → 客户端的边界)。
// **它不写任何业务数据**:首页是纯读页,没有幂等锚要设(PRD §3.6)。
//
// ── 每一块独立失败,绝不整页白屏 ─────────────────────────────────────────────
// `block()` 把每一块的取数包起来:失败 → 记一条 `[home] … 取数失败` 的 warn(**必须留声音**:静默失败的形态是
// 「首页看起来正常但那一块空着」,而没人知道),返回该块的「没有」形态,页面把那一块整块不渲染。
//
// ── 租户来源 ────────────────────────────────────────────────────────────────
// 已登录用会话里的租户(`user.tenantId`),未登录用 Host 解析的租户 —— 与 multi-tenant-isolation 一致,不接受传参。

async function block<T>(name: string, fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    console.warn(`[home] ${name} 取数失败,该块本次不渲染:`, e instanceof Error ? e.message : e);
    return fallback;
  }
}

export interface HomeData {
  loggedIn: boolean;
  tenantName: string;
  /** 未登录才有(手机欢迎卡:登录 / 注册入口)。 */
  guest: GuestHeadline | null;
  /**
   * 租户开着返水没有 —— 欢迎卡底部那条「有效投注按比例返现」横幅的开关。
   * 与已登录的「待领返水」胶囊读**同一个** `rebateEnabledOf`:关着返水的站点摆这一条,
   * 等于向没注册的人承诺一件这里没有的事,而注册完他一分返水也见不到。
   */
  rebateEnabled: boolean;
  /** 已登录且余额读得到才有(手机余额卡);读不到 = 该块整块不渲染,不写一个假的 `$0.00`。 */
  account: HomeAccount | null;
  banners: BannerSlide[];
  notice: HomeNotice | null;
  /** 手机分类卡片:由 `floors` 里的分类楼层推出来(同一份数据,不另取一次)。 */
  categoryCards: HomeCategoryCard[];
  /** 「游戏大厅 N 个厅 · 全部 M 款 ›」那一行;由 `categoryCards` 推出来,不另数一次。 */
  halls: HomeHalls;
  /** 余额卡上那颗「待领返水」胶囊;不到领取门槛 = null(整颗不渲染)。 */
  claim: HomeClaim | null;
  /** 余额卡底部一行(签到 / 推广 / 客服);租户关掉哪项就没那一格。 */
  cells: HomeCell[];
  floors: HomeFloors<HomeFloorGame>;
  /**
   * 首页版式(PRD `2026-09-23-mobile-demo-panel` §11)。`lotto` 只在「开着演示模式 + 登的是演示号 + 点过演示 2」时出现,
   * 判定单源 `demoModeConfig.demoHomeVariant`;其余一律 `default`(正常玩家首页不变)。
   */
  variant: DemoHomeVariant;
  /** 只有 `variant === 'lotto'` 且本站开着六合彩时才取;否则 null(开奖版里那张卡不渲染)。 */
  lottery: HomeLottery | null;
}

const imgUrl = (id: string) => `/api/games/image/${id}`;

/** Banner 的四张图回退链(与旧首页同一份:桌面暗→桌面亮;移动亮→桌面亮;移动暗→移动亮→桌面暗→桌面亮)。 */
export function bannerSlides(rows: Awaited<ReturnType<typeof getEnabledBanners>>): BannerSlide[] {
  return rows
    .filter((b) => b.imageDeskLightId) // 桌面亮色图必有;异常缺图的行跳过,避免开天窗
    .map((b) => {
      const deskL = b.imageDeskLightId!;
      const deskD = b.imageDeskDarkId ?? deskL;
      const mobL = b.imageMobLightId ?? deskL;
      const mobD = b.imageMobDarkId ?? b.imageMobLightId ?? b.imageDeskDarkId ?? deskL;
      return {
        href: b.ctaHref && b.ctaHref.trim() !== '' ? b.ctaHref : '#',
        deskLight: imgUrl(deskL), deskDark: imgUrl(deskD), mobLight: imgUrl(mobL), mobDark: imgUrl(mobD),
      };
    });
}

/**
 * 开奖卡的取数(演示「开奖版」专用,PRD §11)。**与六合彩页(`/api/lottery/draws`)同样的读函数、同一个纯层阶段判定** ——
 * 首页与投注页说同一个结论。形状取回自 2026-09-20 删掉的那版(`git show dabe8679^`),另补回上期号码:
 * 已结算期 + 导入历史按六合彩页同一个合并口径(`mergeRecentWithHistory`)取最新一期;上一期还在开奖中就说「开奖中」。
 */
async function loadLottery(tenant: Tenant, userId: string | null): Promise<HomeLottery | null> {
  const cfg = await loadLotteryConfig(tenant.id);
  if (!cfg.enabled) return null;
  const [draw, next, settled, imported] = await Promise.all([
    currentDraw(tenant.id), nextScheduledDraw(tenant.id), recentSettled(tenant.id, 'hk6', 3), historyForPlayer(tenant.id, 'hk6', 3),
  ]);
  const [pendingPrev, mineAgg] = await Promise.all([
    pendingResultDraw(tenant.id, 'hk6', draw?.id),
    draw && userId
      ? prisma.lotteryBet.aggregate({ _count: true, _sum: { amountCents: true }, where: { tenantId: tenant.id, userId, drawId: draw.id, status: 'PENDING' } })
      : Promise.resolve(null),
  ]);
  const latest = mergeRecentWithHistory(playerRecentDraws(cfg, settled), imported, 1)[0] ?? null;
  return {
    currentDraw: draw ? { issue: draw.issue, closeAt: draw.closeAt.toISOString(), drawDate: drawDateOrFallback(draw.drawDate, draw.closeAt) } : null,
    nextDraw: next ? { issue: next.issue, openAt: next.openAt ? next.openAt.toISOString() : null, drawDate: drawDateOrFallback(next.drawDate, next.closeAt) } : null,
    mine: mineAgg && mineAgg._count > 0 ? { count: mineAgg._count, total: formatUsdCents(mineAgg._sum.amountCents ?? 0n) } : null,
    last: latest ? { issue: latest.issue, normals: latest.normals, special: latest.special } : null,
    pendingIssue: pendingPrev ? pendingPrev.issue : null,
    serverNowMs: Date.now(),
  };
}

/**
 * 首页要的全部东西。`tenant` 为 null(域名对不上任何租户)= 首页只给一个空壳,不抛。
 * `user` 是 `getCurrentUser()` 的结果(已含「租户被暂停就当未登录」那道闸)。
 */
export async function loadHomePage(args: { tenant: Tenant | null; user: (User & { tenant: { name: string } }) | null; demoCookie?: string | null }): Promise<HomeData> {
  const { tenant, user } = args;
  const empty: HomeData = {
    loggedIn: !!user, tenantName: tenant?.name ?? '游戏大厅', guest: null, rebateEnabled: false, account: null, banners: [],
    notice: null, categoryCards: [], halls: { count: 0, total: 0 }, claim: null, cells: [],
    floors: { floors: [], empty: 'no-games' }, variant: 'default', lottery: null,
  };
  if (!tenant) return empty;

  const uid = user?.id ?? null;

  // 站点时区:「昨日返水」的「昨日」按**租户配的时区**算,不是服务器时区,也不是浏览器时区
  // (ADR-42;与返水明细页的归属日同一个 `rebateDateKey`,两页各算一遍必然漂)。
  const tz = tenantTzOffsetMin(tenant);
  const yesterdayKey = rebateDateKey(new Date(Date.now() - 24 * 60 * 60 * 1000), tz);

  const variant = demoHomeVariant({ tenantConfig: tenant.config, userId: uid, cookie: args.demoCookie });

  const [floors, banners, promos, balance, notice, yesterday, claim, cells, lottery] = await Promise.all([
    block('楼层', async () => {
      const [games, vendorOverrides, tenantImages, maps] = await Promise.all([
        homeCatalog(tenant.id), loadVendorOverrides(), loadTenantVendorImages(tenant.id), loadCategoryMaps(tenant.id),
      ]);
      // 两个虚拟楼层各自独立失败:取不到热门 / 最近玩过,只是少那一层,分类楼层照常出。
      const [hotCodes, recent] = await Promise.all([
        block('热门', () => hotGameCodes(tenant.id), [] as string[]),
        uid ? block('最近玩过', async () => (await recentGames(tenant.id, uid)).map((r) => ({ code: r.code })), [] as Array<{ code: string }>) : Promise.resolve([] as Array<{ code: string }>),
      ]);
      const categoryKeys = categoryKeysById(maps);
      return buildHomeFloors({ games, homeHiddenIds: maps.homeHiddenIds, vendorOverrides, tenantImages, categoryKeys, hotCodes, recent });
    }, empty.floors),
    block('Banner', async () => bannerSlides(await getEnabledBanners(tenant.id)), [] as BannerSlide[]),
    // 活动读侧(`listPlayerPromotions`)**只给未登录欢迎卡那一句**(`guestHeadline`)用,已登录玩家不需要这一份,不取(省一次查询)。
    user ? Promise.resolve([] as Awaited<ReturnType<typeof listPlayerPromotions>>) : block('优惠', () => listPlayerPromotions(tenant.id, uid), []),
    // 余额只给手机余额卡用(已登录才取)。口径与全站一致:`getUserBalance` → `formatUsd`,符号在这里出、组件不拼。
    user ? block('余额', () => getUserBalance(user.id, user.tenantId, ACCOUNT_CURRENCY), null) : Promise.resolve(null),
    // 公告只给已登录玩家看(与原来的 `/api/announcements` 同一个可见范围:那个接口要求登录)。
    user ? block('公告', async () => (await listPublishedAnnouncements(tenant.id))[0] ?? null, null) : Promise.resolve(null),
    // 昨日返水:与返水明细页的「当日合计」**同一个函数**(`rebateDayTotal` 读事件表 + 同一个归属日口径)。
    // 改读 `RebateSettlement` 会更省,但冲正会减它而明细里那一行还在,两个数就对不上了(见 frontend-aurora 规范)。
    user ? block('昨日返水', () => rebateDayTotal({ tenantId: tenant.id, userId: user.id, day: yesterdayKey, tzOffsetMin: tz, venueKey: null }), null as bigint | null) : Promise.resolve(null),
    // 待领返水:**只在真能领到时才给**(到门槛),否则整颗胶囊不渲染 —— 点进去被拒的入口比没有更糟。
    user ? block('待领返水', () => rebateOverview(tenant, user.id), null) : Promise.resolve(null),
    // 余额卡底部三格的「开没开」:签到调签到自己的读侧(顺带拿到「今天还能不能签」那个红点),推广与客服调各自的判定。
    user ? block('签到状态', () => getCheckinStatus(user.id, tenant.config), null) : Promise.resolve(null),
    // 开奖卡只给演示「开奖版」取(正常玩家首页没有这张卡,不白查)。
    variant === 'lotto' ? block('开奖卡', () => loadLottery(tenant, uid), null) : Promise.resolve(null),
  ]);

  const homePromos = promos.map((p) => ({
    id: p.id, kind: p.kind, name: p.name, description: p.description, state: p.state,
    terms: {
      percent: p.terms.percent, maxBonusCents: p.terms.maxBonusCents, wageringMultiplier: p.terms.wageringMultiplier,
      tiers: p.terms.tiers, ladderPercents: p.terms.ladderPercents, boostBps: p.terms.boostBps,
    },
  }));

  const cards = categoryCards(floors.floors);

  return {
    loggedIn: !!user,
    tenantName: tenant.name,
    guest: user ? null : guestHeadline(homePromos),
    rebateEnabled: rebateEnabledOf(tenant.config ?? null),
    account: user && balance != null
      ? {
        balance: formatUsd(fromMinorUnits(balance, ACCOUNT_CURRENCY)),
        // 一分都没有 → null(那一行整条不渲染);`+` 由这里出,组件不拼符号。
        yesterdayRebate: yesterday != null && yesterday > 0n ? `+${formatUsdCents(yesterday)}` : null,
      }
      : null,
    banners,
    notice: notice ? { id: notice.id, title: notice.title, body: notice.body } : null,
    categoryCards: cards,
    halls: hallsSummary(cards),
    // 租户关了返水就没有这颗胶囊;开着但没到门槛也没有(`claimableCents < minClaimCents`)。
    claim: user && claim && rebateEnabledOf(tenant.config ?? null) && claim.claimableCents >= claim.minClaimCents && claim.claimableCents > 0n
      ? { label: '待领返水', amount: formatUsdCents(claim.claimableCents), href: '/rebate' }
      : null,
    // 三格的「开没开」各用各功能自己的判定(与个人中心 / 头像下拉同一个函数,不在这里另判):
    // 点进去会被弹回来的入口比没有更糟。
    cells: user
      ? balanceCells({
        checkin: cells ? { enabled: cells.enabled, canClaim: cells.canClaim } : null,
        referralEnabled: referralEntryVisible(tenant),
        supportEnabled: isSupportEnabled(tenant),
      })
      : [],
    floors,
    variant,
    lottery,
  };
}

/**
 * 首页公告条要的那一条公告,单独取(新版玩家前端 /v2 首页用,T09a)。/v2 首页不整份调 `loadHomePage`(D-675 ④),只要这一块。
 *
 * **与 `loadHomePage` 里「公告」那一块同一个来源、同一个可见范围**:`listPublishedAnnouncements` 的第一条(置顶优先、再按新旧),
 * **只给已登录玩家**(与原 `/api/announcements` 一样要求登录);取失败同样记 `[home] 公告 取数失败` 的 warn、返回 null(整条不渲染)。
 * 两处目前各写一遍(T09a 卡只许本文件新增导出、不许改 `loadHomePage` 函数体);**收敛条件**:下一次允许改 `loadHomePage` 时,
 * 让它的「公告」块改调本函数。在那之前 `test/v2Home.test.ts`「公告同一口径」钉着两处取法一致。
 *
 * 多一道:会话里的租户与 Host 解析出的租户对不上就当未登录(与 /v2 外壳布局取会话同一条判据)。
 *
 * `read` 是读公告的那一步,默认就是 `listPublishedAnnouncements`;只为单测能注入一个「一定有公告」的桩,
 * 证明访客 / 别的租户是被**门挡住、没去查**,而不是「查了碰巧没有」(调用方一律不传)。
 */
export async function loadHomeNotice(
  args: { tenant: Tenant | null; user: Pick<User, 'id' | 'tenantId'> | null },
  read: (tenantId: string, limit: number) => Promise<HomeNotice[]> = listPublishedAnnouncements,
): Promise<HomeNotice | null> {
  const { tenant, user } = args;
  if (!tenant || !user || user.tenantId !== tenant.id) return null;
  return block('公告', async () => {
    const n = (await read(tenant.id, 1))[0];
    return n ? { id: n.id, title: n.title, body: n.body } : null;
  }, null);
}
