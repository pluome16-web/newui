// 亚洲版首页的**判定口径**(2026-09-20,PRD `docs/prd/2026-09-20-asia-home.md`)。纯函数,无 IO、无 `server-only`。
//
// 为什么单独成文件:首页的「楼层怎么排 / 未登录首屏说什么」全是**改坏了不报错、只会悄悄错**的判定
// (楼层少一个厅 · 未登录首屏写了一个没人发的金额),
// 必须能被真正跑到。取数在 `homePage.ts`(server-only),这里只放判定,并且**会进客户端包**
// (楼层组件是客户端组件)—— 所以只许 import 客户端安全的纯模块(`clientBundleSafety` 守卫钉着)。
//
// 两块判定,各自的承重口径写在各自上方:
//  ① 楼层(`buildHomeFloors`)—— 展示单位由「这个厅有没有厂商」**推出来**,不做成运营要填的第四个开关;
//  ② 未登录首屏(`guestHeadline`)—— 读运营真配的活动,一条都没配时**不许诺金额**;
// 勘误(2026-09-20 PO 定):首页的「非游戏宫格」(`quickGridCells`)、「领优惠」卡(`promoRailCards`)、「待领」一行(`claimRowOf`)、
// 开奖卡的「上期号码」(`lastDrawView`)、余额卡 / 返水·VIP 卡 / 客服卡的数据契约**全部随对应的块删除**,判定函数随之删除,别再找。
// 勘误二(2026-09-20 晚 PO 定,照参考截图):**手机首页删除六合彩开奖卡**,原位置换成三块(只在手机):**可用余额卡**(`HomeAccount`)、
// **游戏一级分类卡片**(`categoryCards`:由楼层的分类楼层推出来)、**推广 / 在线客服 / VIP / 返水四个按钮**(`quickLinks`)。
// 这三块是**新设计**,不是把上面删掉的宫格 / 余额卡 / 客服卡原样找回。
// 勘误三(2026-09-21,NFGG 手机端整体替换,设计稿 `docs/prototypes/2026-09-21-nfgg-h5-首页.html`):**手机版面以 NFGG 设计稿为准**,
// 上面「勘误二」那三块里只有余额卡与分类卡片留了下来、且两块都重做;`quickLinks` **整块退役**(三格并进余额卡底部,见 `balanceCells`)。
// 桌面版面一个字没改 —— 本段所有判定只喂 `lg:hidden` 的容器。

import { buildCategoryList } from '@/app/games/categories';
import { buildProviderList, mergeVendorDefs, type VendorOverride, type VendorArt } from '@/app/games/providers';
import { formatUsdCents } from './money';
import type { TenantVendorImageMap } from './vendorImageSpec';
import type { PromoCopyInput } from './promoPlayerCopy';
import type { LobbyGame } from '@/components/lobby/LobbySections';

// ─────────────────────────────────────────────────────────────────────────────
// ① 楼层:主推游戏 + 厂商
// ─────────────────────────────────────────────────────────────────────────────

/** 每厅在首页最多插几款主推(排在厂商卡之前)。运营勾得再多,首屏橱窗也只放这么多。 */
export const HOME_FEATURED_CAP = 4;
/** 「游戏卡」单位的厅(没有第三方厂商可列的,如自研彩票 / 原创)橱窗上限,与旧首页 `FLOOR_CAP` 同数。 */
export const HOME_GAME_CAP = 12;

/** 楼层判定要的最小游戏字段;首页实际传 `BrowseGame`(带 href / 图 / 遮罩),这里只声明用得到的。 */
export type FloorGame = Pick<LobbyGame, 'code' | 'kind' | 'provider' | 'categoryId' | 'categoryLabel' | 'categorySort'> & {
  /** 分类大卡底图要从本厅的游戏封面里挑一张(`coverOf`),所以楼层判定要看得见它。 */
  imageUrl?: string | null;
  homeFeatured?: boolean;
  homeFeaturedSort?: number | null;
  /** 非空 = 维护中 / 疑似退市(看得见点不进)。**热门榜不收它**:把点不进去的游戏摆在最显眼的位置是错的。 */
  maskLabel?: string | null;
};

/** 楼层里下发给浏览器的游戏形状:游戏卡要的全部字段 + 主推标记。`BrowseGame` 满足它。 */
export type HomeFloorGame = LobbyGame & { homeFeatured?: boolean; homeFeaturedSort?: number | null };

export interface HomeVendorCard {
  id: string;
  label: string;
  short: string;
  /** 这家厂商**在这个厅里**的上架款数(「312 款 ›」)。 */
  count: number;
  /** 该厂商已上架游戏的封面图;无可用封面时为 null。 */
  gameImageUrl: string | null;
  /** 租户自传的图 id(平台不传图);null = 用内置封面 `art`。 */
  heroImageId: string | null;
  /**
   * 内置封面(渐变 + 大号图案),**不跟主题色走**(PO 2026-09-20:满屏主题色不好看,厂商入口要像游戏卡那样自带背景)。
   * 只在没有运营图时用;色值定义在厂商注册表 `providers.ts`(与游戏封面渐变同属「内容」),这里只搬运。
   */
  art: VendorArt;
}

export type HomeFloorKind = 'category' | 'hot' | 'recent';

export interface HomeFloor<G extends FloorGame> {
  /** 分类楼层 = 分类 id(落点 `/games/category/<id>` 与楼层锚点都用它);虚拟楼层 = `hot` / `recent`。 */
  id: string;
  /**
   * `category` = 运营的分类厅;`hot` / `recent` = 两个**虚拟楼层**(不对应任何分类:热门榜与「我最近玩过」)。
   * 组件按它分岔:虚拟楼层只出游戏卡、不出厂商卡,也没有「厂商」这一说。
   */
  kind: HomeFloorKind;
  /**
   * 手机左竖条的图标键。分类楼层 = 该分类的稳定 key(`live` / `egame` / `fishing` …;运营自建的分类没有 key → null,
   * 组件给通用图标);虚拟楼层 = `hot` / `recent`。**键的含义在 `HomeFloorIcon`**,这里只搬运,不认识任何分类。
   */
  iconKey: string | null;
  /** 本站实际显示的分类名(租户覆盖后)。**组件里不许出现任何分类名**,标题只来自这里。 */
  title: string;
  /** 标题下面那句说明(虚拟楼层才有:「近期投注最多的游戏」);分类楼层为 null。 */
  sub: string | null;
  /** 该厅全量款数(「全部 N 款 ›」),不是橱窗里那几款。 */
  total: number;
  /** 「全部 N 款 ›」的落点;「最近玩过」没有全量页 → null(该链接不渲染)。 */
  href: string | null;
  /**
   * 展示单位。`vendor` = 厂商卡(可在前面插运营勾的主推游戏);`game` = 游戏卡。
   * **由数据推出来**:这个厅里有(没被平台隐藏的)第三方厂商 → 厂商卡,否则游戏卡。虚拟楼层恒为 `game`。
   * 理由:各厅的货不是同一种东西 —— 电子有十几家厂商、玩家认牌子;彩票只有自研六合彩,根本没有厂商可列。
   */
  unit: 'vendor' | 'game';
  /** `vendor` 单位:运营勾的主推游戏(≤ `HOME_FEATURED_CAP`);`game` 单位:橱窗游戏(主推在前,≤ `HOME_GAME_CAP`)。 */
  games: G[];
  /** `game` 单位恒为空。 */
  vendors: HomeVendorCard[];
  /** 游戏卡角标,按游戏 code 索引:热门榜前三名 `TOP1` … `TOP3`。 */
  badges: Record<string, string>;
  /**
   * 分类入口大卡的底图(2026-09-21 NFGG 手机首页)。**分类楼层才有**,虚拟楼层恒为 null。
   * 口径见 `coverOf`:取这个厅里**热度最高且有封面**那款游戏的封面;都没有封面 → null,
   * 组件用 `iconKey` 的渐变 + 线稿兜底。
   * ⚠️ **前端只判断有没有,不关心它从哪来** —— 将来运营要能给厅单独传图(设计稿里的第①层回落),
   * 改的是这里的取值,组件一行不用动。
   */
  coverUrl: string | null;
  // 勘误(2026-09-20 晚 PO 定):游戏卡名字下面的小字整行删除(「最近玩过」的「2 小时前」、热门补位的「主推」也在内),
  // 原来的 `notes`(按游戏 code 索引的副标题)与 `agoLabel`、`recent[].ago` 随之删除 —— 没有消费方就不留。
}

export type HomeFloorsEmpty = 'no-games' | 'all-hidden' | null;

export interface HomeFloors<G extends FloorGame> {
  floors: HomeFloor<G>[];
  /**
   * 一个厅都出不来时说明为什么:`no-games` = 租户还没上架任何(玩家可见的)游戏;
   * `all-hidden` = 有游戏,但运营把每个厅都从首页拿掉了。两种都要换成一句说明 + 去游戏厅的入口,**不留一片空白**。
   * 虚拟楼层(热门 / 最近玩过)出得来时就不算「空」。
   */
  empty: HomeFloorsEmpty;
}

/** 主推排序:有序号的按序号升序在前,没序号的排后面;同序按名字兜底,保证每次渲染顺序稳定。 */
function byFeatured<G extends FloorGame & { name?: string }>(a: G, b: G): number {
  const sa = a.homeFeaturedSort ?? Number.POSITIVE_INFINITY;
  const sb = b.homeFeaturedSort ?? Number.POSITIVE_INFINITY;
  if (sa !== sb) return sa < sb ? -1 : 1;
  return (a.name ?? a.code).localeCompare(b.name ?? b.code);
}

/** 热门楼层最多几款;手机 2 列铺 4 行,电脑一行横滑。 */
export const HOME_HOT_CAP = 8;
/**
 * 热门楼层的**最低款数**:按投注热度排出来的不足这个数时,用运营勾的「首页主推」补到这个数(补位的卡不带 TOP 角标)。
 * 理由:新站 / 刚上线的租户没有几条投注,热门楼层要么空着(首页缺一块)、要么只有一两款(像坏了)。
 * 补位是**产品口径**,不是兜底数据 —— 热门榜说的是「投注最多」,补位卡**不带 TOP 角标**,不冒充热度(2026-09-20 晚起卡片上不再有「主推」小字,靠没有 TOP 角标区分)。
 */
export const HOME_HOT_MIN = 6;
/** 「最近玩过」最多几款(玩家自己的记录,不是榜单)。 */
export const HOME_RECENT_CAP = 8;

function virtualFloor<G extends FloorGame>(
  kind: 'hot' | 'recent',
  f: { title: string; sub: string; total: number; href: string | null; games: G[]; badges?: Record<string, string> },
): HomeFloor<G> {
  return {
    id: kind, kind, iconKey: kind, title: f.title, sub: f.sub, total: f.total, href: f.href, unit: 'game',
    games: f.games, vendors: [], badges: f.badges ?? {}, coverUrl: null,
  };
}

/**
 * 分类入口大卡的底图 —— **取这个厅里「热度最高且有封面」那款游戏的封面**(2026-09-21 NFGG 手机首页,设计稿 §catsHtml)。
 *
 * 为什么不是「随便一张」:大卡是这个厅的门面,拿一款没人玩的冷门游戏当脸不合适;热度榜是现成数据,不额外取一次。
 * 榜上没有这个厅的游戏(新站 / 冷门厅)时回落到**本厅第一款有封面的游戏**,再没有就 null(组件用渐变 + 线稿兜底)。
 * 遮罩中的游戏(维护 / 疑似退市)不当门面 —— 与热门榜不收它同一条理由。
 *
 * ⚠️ 排序要**稳定**:同名次(都不在榜上)时按 code 兜底,否则同一份数据两次渲染可能给出不同的图。
 */
export function coverOf<G extends FloorGame>(list: readonly G[], hotRank: ReadonlyMap<string, number>): string | null {
  const withArt = list.filter((g) => !!g.imageUrl && !g.maskLabel);
  if (withArt.length === 0) return null;
  const rank = (g: G) => hotRank.get(g.code) ?? Number.POSITIVE_INFINITY;
  const best = [...withArt].sort((a, b) => (rank(a) !== rank(b) ? rank(a) - rank(b) : a.code.localeCompare(b.code)))[0];
  return best.imageUrl ?? null;
}

/**
 * 算首页楼层。**清单来自上架数据**(`buildCategoryList`,与顶栏品类条同源)—— 硬编码分类名的话,
 * 运营新建的厅永远上不了首页;顺序 = 后台的分类排序(`categorySort`,不按热度自动排:白标各家主打品类不同)。
 *
 * - `homeHiddenIds`:运营把这个厅从**首页**拿掉。只影响首页 —— 顶栏 / 游戏厅 / 下注都不看它(那是 `hiddenIds` 整站隐藏);
 *   热门榜也不收这些厅里的游戏(运营不想在首页看到那个厅,热门里冒出来是同一件事的另一条路);
 * - 厂商清单走 `buildProviderList` + `mergeVendorDefs`:**与厅内厂商胶囊同一份合并**,显示名 / 排序 / 平台隐藏三项一致,
 *   并且厂商图(只有租户自传这一档,没传 = 内置封面)也在同一处算出来;
 * - 一个厅没有任何玩家可见的游戏就不会出现在 `games` 里,自然不成楼层(空厅不渲染)。
 *
 * ── 两个虚拟楼层(PO 2026-09-20 追加,原型的「热门」与新要求的「最近玩过」)────────────────────
 * 排在分类楼层**前面**:最近玩过(已登录且有记录)→ 热门 → 各分类。它们不是分类,不受 `homeHiddenIds` 管辖(热门里的游戏另行滤),
 * 没有货就整层不渲染(`null`,不留空标题)。
 *  · `hotCodes`:按投注热度倒序的游戏 code(服务端 `homeHot.hotGameCodes` 算,这里只做展示口径:滤掉目录里没有的 / 遮罩的 /
 *    被首页隐藏厅里的,取前 `HOME_HOT_CAP`,前三名挂 TOP 角标,不足 `HOME_HOT_MIN` 用主推补位);
 *  · `recent`:玩家最近玩过的游戏(已按时间倒序去重),`ago` 是服务端算好的「2 小时前」;目录里没有的(已下架)跳过。
 */
export function buildHomeFloors<G extends FloorGame & { name?: string }>(args: {
  games: G[];
  homeHiddenIds: ReadonlySet<string>;
  vendorOverrides: VendorOverride[];
  /** 租户自传的厂商图:**分类 id → 厂商码 → 图 id**(每个分类各传各的,PO 2026-09-20 定)。 */
  tenantImages: Readonly<TenantVendorImageMap>;
  /** 分类 id → 该分类的稳定 key(竖条图标用);缺省 = 都没有 key。 */
  categoryKeys?: Readonly<Record<string, string | null>>;
  hotCodes?: readonly string[];
  recent?: ReadonlyArray<{ code: string }>;
}): HomeFloors<G> {
  const cats = buildCategoryList(args.games);
  const shown = cats.filter((c) => !args.homeHiddenIds.has(c.id));
  // 热度名次:code → 第几名。分类大卡底图按它挑「这个厅里最热的那款有封面的游戏」。
  const hotRank = new Map((args.hotCodes ?? []).map((c, i) => [c, i] as const));

  const categoryFloors = shown.map((c): HomeFloor<G> => {
    const list = args.games.filter((g) => g.categoryId === c.id);
    const keys = buildProviderList(list).map((p) => p.id);
    // **只取这个分类自己的图**:同一家厂商在别的分类里传的图不会串过来
    const defs = mergeVendorDefs(keys, args.vendorOverrides, args.tenantImages[c.id] ?? {});
    const vendors: HomeVendorCard[] = defs.map((d) => ({
      id: d.id,
      label: d.label,
      short: d.short,
      count: list.filter((g) => g.kind === 'provider' && g.provider === d.id).length,
      gameImageUrl: list.find((g) => g.kind === 'provider' && g.provider === d.id && g.imageUrl)?.imageUrl ?? null,
      heroImageId: d.heroImageId ?? null,
      art: d.art,
    }));
    const featured = list.filter((g) => g.homeFeatured === true).sort(byFeatured);
    const unit: 'vendor' | 'game' = vendors.length > 0 ? 'vendor' : 'game';
    return {
      id: c.id,
      kind: 'category',
      iconKey: args.categoryKeys?.[c.id] ?? null,
      title: c.label,
      sub: null,
      total: list.length,
      href: `/games/category/${c.id}`,
      unit,
      vendors,
      games: unit === 'vendor'
        ? featured.slice(0, HOME_FEATURED_CAP)
        : [...featured, ...list.filter((g) => g.homeFeatured !== true)].slice(0, HOME_GAME_CAP),
      badges: {},
      coverUrl: coverOf(list, hotRank),
    };
  });

  const byCode = new Map(args.games.map((g) => [g.code, g]));
  const virtual: HomeFloor<G>[] = [];

  // 最近玩过
  const recentGames: G[] = [];
  const recentSeen = new Set<string>();
  for (const r of args.recent ?? []) {
    const g = byCode.get(r.code);
    if (!g || recentSeen.has(g.code)) continue;
    recentSeen.add(g.code);
    recentGames.push(g);
    if (recentGames.length >= HOME_RECENT_CAP) break;
  }
  if (recentGames.length > 0) {
    virtual.push(virtualFloor('recent', { title: '最近玩过', sub: '接着上次继续玩', total: recentGames.length, href: null, games: recentGames }));
  }

  // 热门:调用方没传 `hotCodes`(=没去取热度榜)就不出这一层;传了(哪怕是空数组 = 榜上没人)才出,空榜靠主推补位
  const wantHot = args.hotCodes !== undefined;
  const homeVisible = (g: G) => !g.maskLabel && !(g.categoryId && args.homeHiddenIds.has(g.categoryId));
  const hotGames: G[] = [];
  const hotSeen = new Set<string>();
  for (const code of args.hotCodes ?? []) {
    const g = byCode.get(code);
    if (!g || hotSeen.has(code) || !homeVisible(g)) continue;
    hotSeen.add(code);
    hotGames.push(g);
    if (hotGames.length >= HOME_HOT_CAP) break;
  }
  const hotBadges: Record<string, string> = {};
  hotGames.slice(0, 3).forEach((g, i) => { hotBadges[g.code] = `TOP${i + 1}`; });
  if (wantHot && hotGames.length < HOME_HOT_MIN) {
    for (const g of args.games.filter((x) => x.homeFeatured === true && homeVisible(x)).sort(byFeatured)) {
      if (hotGames.length >= HOME_HOT_MIN) break;
      if (hotSeen.has(g.code)) continue;
      hotSeen.add(g.code);
      hotGames.push(g);
    }
  }
  if (wantHot && hotGames.length > 0) {
    virtual.push(virtualFloor('hot', {
      title: '热门', sub: '近期投注最多的游戏', total: args.games.length, href: '/games', games: hotGames, badges: hotBadges,
    }));
  }

  const floors = [...virtual, ...categoryFloors];
  if (floors.length === 0) return { floors: [], empty: cats.length === 0 ? 'no-games' : 'all-hidden' };
  return { floors, empty: null };
}

// ─────────────────────────────────────────────────────────────────────────────
// ② 未登录首屏:读真活动,没配就说别的
// ─────────────────────────────────────────────────────────────────────────────

/** 活动读侧(`listPlayerPromotions`)里首页要用的最小面。金额都是**分的字符串**。 */
export interface HomePromoInput {
  id: string;
  /** 与文案层 `PromoCopyInput['kind']` 同一个联合 —— 活动线新增类型(`signup` / `depositTier` …)时这里跟着变(读侧 `listPlayerPromotions` 会给出全部类型,写窄了就编译不过)。 */
  kind: PromoCopyInput['kind'];
  name: string;
  description: string | null;
  state: string;
  terms: {
    percent: number | null;
    maxBonusCents: string | null;
    wageringMultiplier: number | null;
    tiers: unknown[] | null;
    ladderPercents: number[] | null;
    boostBps: number | null;
  };
}

/** 首页展示得起的活动状态 —— 与 `countPlayerPromotions`(首页角标)同一判据:玩家点进去真能参与的。 */
const LIVE_STATES = new Set(['available', 'running', 'enrollable']);
export const isLivePromo = (p: Pick<HomePromoInput, 'state'>): boolean => LIVE_STATES.has(p.state);

export type GuestHeadline =
  | { kind: 'promo'; title: string; big: string; sub: string | null }
  | { kind: 'plain'; title: string; sub: string };

/** 一条活动都没配时的话。**不许诺任何金额、时效或比例** —— 写一个没人发的数字比留白更糟。 */
export const GUEST_PLAIN: GuestHeadline = {
  kind: 'plain',
  title: '注册开玩,加密货币充提',
  sub: '当前活动与返水规则以站内说明为准',
};

/**
 * 未登录首屏那一句。**只读运营真配的充值类活动**,把真数字抬上来:
 *  · 有「百分比」的 → 大字 `N%`;
 *  · 没有百分比、只有固定金额的 → 大字 `$X`;
 *  · 阶梯 / 按第 N 次充值 / 加成之类**一个数说不清**的 → 不抬数字(退回 `plain`,让玩家去活动页看全貌)。
 * 副行只拼**这条活动真有的**字段(上限 / 打码倍数),缺哪个就少哪个,绝不补一个默认值。
 */
export function guestHeadline(promos: HomePromoInput[]): GuestHeadline {
  for (const p of promos) {
    if (p.kind !== 'deposit' || !isLivePromo(p)) continue;
    const t = p.terms;
    if (t.tiers || t.ladderPercents) continue;
    const sub = [
      t.maxBonusCents && t.percent != null ? `最高 ${formatUsdCents(t.maxBonusCents)}` : null,
      t.wageringMultiplier ? `${t.wageringMultiplier} 倍打码` : null,
    ].filter((x): x is string => !!x).join(' · ');
    if (t.percent != null && t.percent > 0) {
      return { kind: 'promo', title: p.name, big: `${t.percent}%`, sub: sub || null };
    }
    if (t.percent == null && t.maxBonusCents && BigInt(t.maxBonusCents) > 0n) {
      return { kind: 'promo', title: p.name, big: formatUsdCents(t.maxBonusCents), sub: sub || null };
    }
  }
  return GUEST_PLAIN;
}

// ─────────────────────────────────────────────────────────────────────────────
// 首页数据契约(可序列化)—— 服务端 `homePage.ts` 产出、客户端组件消费
// ─────────────────────────────────────────────────────────────────────────────
// 类型放在这个**客户端安全**的纯模块里,而不是 `homePage.ts`(server-only):客户端组件要 import 它们,
// 而 `clientBundleSafety` 守卫会沿引用链找 `server-only`。金额已格式化成字符串、时刻是 ISO 串 ——
// BigInt / Date 过不了服务端 → 客户端的边界。

export interface HomeAccount {
  /** `$1,284.50`(`formatUsd`,与全站余额同一个口径)。**符号由服务端出**,组件不拼 `$`。 */
  balance: string;
  /**
   * 「昨日返水 +$12.40」(2026-09-21 NFGG 手机首页)。已格式化、**自带正号**;昨天一分没有 → null,那一行整条不渲染
   * (写 `+$0.00` 会让玩家以为系统把 0 也当成一笔返水发了)。口径与返水明细同源(`rebateDayTotal` + 站点时区的昨天)。
   */
  yesterdayRebate: string | null;
}

/**
 * 余额卡上那颗绿胶囊「待领返水 $25.00 ›」(2026-09-21 NFGG 手机首页)。
 * **只列真能一键领到的钱** —— 没到领取门槛时整颗不渲染(点进去被拒的入口比没有更糟)。
 */
export interface HomeClaim {
  label: string;
  /** 已格式化的金额串(`formatUsdCents`)。 */
  amount: string;
  href: string;
}

export type HomeCellId = 'checkin' | 'referral' | 'support';

/** 余额卡底部那一行(每日签到 / 推广赚钱 / 在线客服)。`href` 为 null = 客服,走 `openSupport()`,不是链接。 */
export interface HomeCell {
  id: HomeCellId;
  label: string;
  /** 读屏用的一句说明(「今天还没签」);界面上只显示 `label`。 */
  sub: string;
  href: string | null;
  /** 非空 = 圆钮右上角点一个红点(目前只有签到:今天还能签)。 */
  badge: string | null;
}

/**
 * 余额卡底部三格。**租户关掉某项能力,那一格整个不出现**(与 `quickLinks` 退役前同一条判据:
 * 留一个点进去被弹回来的入口比没有更糟);顺序固定 签到 → 推广 → 客服。
 * 每一项的「开没开」由调用方喂**各功能读侧算好的结果**,这里不重算口径。
 */
export function balanceCells(i: {
  /** 签到读侧的结果;租户关了签到 → `enabled:false`。未登录不喂(首页这张卡只在已登录时出现)。 */
  checkin: { enabled: boolean; canClaim: boolean } | null;
  referralEnabled: boolean;
  supportEnabled: boolean;
}): HomeCell[] {
  const out: HomeCell[] = [];
  if (i.checkin?.enabled) {
    out.push({
      id: 'checkin', label: '每日签到', href: '/checkin',
      sub: i.checkin.canClaim ? '今天还没签' : '今天已签到',
      badge: i.checkin.canClaim ? '可签' : null,
    });
  }
  if (i.referralEnabled) out.push({ id: 'referral', label: '推广赚钱', sub: '分享链接按投注比例结算', href: '/referral', badge: null });
  if (i.supportEnabled) out.push({ id: 'support', label: '在线客服', sub: '有问题随时找我们', href: null, badge: null });
  return out;
}

/**
 * 六合彩开奖卡 —— **只在演示版式「开奖版」里出现**(PRD `2026-09-23-mobile-demo-panel` §11,原型「登录 2 · 开奖」)。
 * 2026-09-20 起正常玩家的手机首页没有这张卡(`asia-home` PRD),这里取回的是那次删掉的形状,另补回「上期开奖号码」。
 */
export interface HomeLottery {
  /** 当前在卖期 / 下一期 / 待开奖期的原料;**阶段由前端按 `lotteryPlayerPhase` 现算**(要跟着倒计时切)。 */
  currentDraw: { issue: string; closeAt: string; drawDate: string | null } | null;
  nextDraw: { issue: string; openAt: string | null; drawDate: string | null } | null;
  /** 我在当前在卖期的待开奖注单;没有为 null。 */
  mine: { count: number; total: string } | null;
  /** 上期:已开出的号码;上一期还在开奖中时给 `pending`(那一格写「开奖中」,不拿更早一期的号码冒充)。 */
  last: { issue: string; normals: number[]; special: number | null } | null;
  pendingIssue: string | null;
  /** 服务端此刻。**首渲染用它算阶段与倒计时**(浏览器与服务端对着同一个数,水合才对得上),挂载后再换真钟。 */
  serverNowMs: number;
}

export interface HomeNotice { id: string; title: string; body: string }

// ─────────────────────────────────────────────────────────────────────────────
// ③ 手机首页:游戏大厅入口(2026-09-21 NFGG 手机首页,设计稿 `docs/prototypes/2026-09-21-nfgg-h5-首页.html` 的 `catsHtml`)
// ─────────────────────────────────────────────────────────────────────────────
//
// 勘误(2026-09-21 起以 NFGG 设计稿为准,推翻 2026-09-20 亚洲版首页那一版的**手机版面**):
//  · 分类卡片从「玻璃卡 + 线稿插画」改成「彩色瓷砖 + **真实游戏封面** + 半透明线稿图案」——
//    PO 明确「不能继续用不相关占位插画」;
//  · 尺寸从「2 列 big/wide + 4 列 small」改成「第 1 张竖长大卡(占两行)+ 右边两张横卡 + 第 4 张起横滑 84px 小块」;
//  · 原来的「推广 / 在线客服 / VIP / 返水 四个圆形按钮」(`quickLinks`)整块退役 ——
//    设计稿把「签到 / 推广 / 客服」并进了余额卡底部一行(`balanceCells`),VIP 与返水的门改走底部 Tab 的「活动」
//    (优惠中心五个标签)与余额卡上那颗「待领返水」胶囊。**每种屏宽都还有门**,不是删了入口。
//  · 桌面端不受影响:这一段只喂 `lg:hidden` 的容器。

/**
 * 分类卡片的三种尺寸:`big` = 左侧竖长大卡(跨两行)、`wide` = 右侧两张横卡、`small` = 下面横滑条里的 84px 小块。
 * **尺寸由「第几个」推出来,不由分类名推**:组件里不许出现任何分类名(运营新建的厅永远上不了首页的老毛病)。
 */
export type CategoryCardSize = 'big' | 'wide' | 'small';

export interface HomeCategoryCard {
  id: string;
  /** 本站实际显示的分类名(租户覆盖后)。 */
  title: string;
  /** 插画键 = 分类的稳定 key(`live` / `egame` …);自建分类没有 key → null,组件给通用图案 + 中性渐变。 */
  iconKey: string | null;
  /** 该厅全量款数(「128 款」)。 */
  total: number;
  href: string;
  size: CategoryCardSize;
  /**
   * 底图(真实游戏封面)。**只有 `big` / `wide` 三张大块用它** —— 图缩到 84px 只剩一团色块,
   * 四个小块并排会糊成一片,分不出哪个是哪个(设计稿原话)。所以 `small` 的这一项恒为 null。
   */
  coverUrl: string | null;
}

/** 「游戏大厅 8 个厅 · 全部 1,692 款 ›」那一行。`total` 是各分类厅 `total` 之和。 */
export interface HomeHalls { count: number; total: number }

export function hallsSummary(cards: readonly HomeCategoryCard[]): HomeHalls {
  return { count: cards.length, total: cards.reduce((n, c) => n + c.total, 0) };
}

/**
 * 首页「游戏大厅」入口卡片。**只取楼层里的分类楼层**(不要「热门 / 最近玩过」两个虚拟楼层),所以:
 *  · 运营在分类页把某个厅从首页拿掉(`homeHidden`),这里也没有它;没有可见游戏的空厅也没有(楼层本来就不出空厅);
 *  · 顺序 = 楼层顺序 = 顶栏品类条顺序(同一个分类排序),不另排一次。
 * 尺寸:第 1 个 `big`、第 2~3 个 `wide`、第 4 个起 `small`。
 * 两个**版面不留天窗**的特例(设计稿只写了 1 厅那一档,2 厅是同一个道理):
 *  · 只有 1 个厅 → 那一张也给 `big`,组件把它铺满整行(设计稿 `.cats[data-n="1"]`);
 *  · 恰好 2 个厅 → 两张都给 `wide`。给 `big + wide` 的话大卡跨两行、右下角空一格,那正是「天窗」。
 * 没有 `href` 的分类楼层不出卡(点了没有落点的卡比没有更糟;分类楼层恒有 href,这条是兜底)。
 */
export function categoryCards<G extends FloorGame>(floors: HomeFloor<G>[]): HomeCategoryCard[] {
  const cats = floors.filter((f) => f.kind === 'category' && f.href);
  const size = (i: number): CategoryCardSize => {
    if (cats.length === 1) return 'big';
    if (cats.length === 2) return 'wide';
    return i === 0 ? 'big' : i <= 2 ? 'wide' : 'small';
  };
  return cats.map((f, i) => {
    const sz = size(i);
    return {
      id: f.id,
      title: f.title,
      iconKey: f.iconKey,
      total: f.total,
      href: f.href!,
      size: sz,
      coverUrl: sz === 'small' ? null : f.coverUrl,
    };
  });
}
