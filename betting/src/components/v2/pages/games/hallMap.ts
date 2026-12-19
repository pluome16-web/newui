// /v2 游戏大厅的**纯判定**(P3):设计稿分类 ↔ 平台厅、回跳游戏、取数地址。无 IO,客户端与服务端都能 import。
//
// ── 设计稿分类 ↔ 平台厅(data-map §3 M5,本单定)──────────────────────────────
// 设计稿七个分类(`V2_GAME_CATEGORIES`)各对一个平台**内置分类的稳定 key**(`src/lib/gameCategories.ts`
// `BUILTIN_CATEGORIES`)。key 不是厅 id:厅 id 是该分类在库里的行 id,由页面服务端按 key 查
// (`loadCategoryMaps(tenant.id).byKey`)后交给 `hallPage(tenant.id, 厅 id)`。对不上的分类 = 空厅,显示设计稿空态。
//   · fish-db:设计稿把它画成捕鱼的第二个厅(厂商条 BG / DB 切换)。平台厂商注册表里没有 DB 这家,
//     也没有「DB 捕鱼」这个厅 → 空厅。fish 对整个「捕鱼」厅,厅内厂商用平台自己的胶囊切。
//   · chain(链游):设计稿本身就是空态;平台的「加密指数」是指数行情对赌,不是链游 → 不对。
//   · 平台的「棋牌」「原创」「加密指数」三个厅在设计稿七类里没有位置 → /v2 大厅看不到(写进 closing-diff-P3,待 PO)。

import { V2_GAME_CATEGORIES } from '@/lib/v2/actions';
import { v2LoginHref } from '@/lib/v2/nextPath';

export const V2_HALL_MAP: Readonly<Record<string, string | null>> = {
  lottery: 'lottery',
  slots: 'egame',
  live: 'live',
  sports: 'sports',
  fish: 'fishing',
  'fish-db': null,
  chain: null,
};

/** 设计稿分类 → 平台内置分类 key;不认识的分类、对不上的分类都是 null。 */
export function v2HallKey(cat: string): string | null {
  if (!V2_GAME_CATEGORIES.includes(cat)) return null;
  return V2_HALL_MAP[cat] ?? null;
}

/** 设计稿分类名(`names`)。 */
export const V2_CATEGORY_NAMES: Readonly<Record<string, string>> = {
  lottery: '彩票', slots: '电子', live: '视讯', sports: '体育', fish: '捕鱼', 'fish-db': '捕鱼', chain: '链游',
};

/** 分类栏的六项与顺序(设计稿 `sections`;fish-db 不单列,归在捕鱼下)。 */
export const V2_LOBBY_TABS: readonly string[] = ['lottery', 'slots', 'live', 'sports', 'fish', 'chain'];

/** 分类栏里该点亮哪一项(设计稿 `category=k==='fish-db'?'fish':k`)。 */
export function v2LobbyTab(cat: string): string {
  return cat === 'fish-db' ? 'fish' : cat;
}

/** `/v2/games` 去哪:设计稿分类顺序的第一个(`V2_GAME_CATEGORIES[0]`)。 */
export function v2GamesIndexHref(): string {
  return `/v2/games/${V2_GAME_CATEGORIES[0]}`;
}

/** 卡片形态:电子 / 彩票是三列方卡(view-slots / view-lottery),其余是整行横幅卡(view-live / fish / sports)。 */
export function v2CardShape(cat: string): 'tile' | 'banner' {
  return cat === 'slots' || cat === 'lottery' ? 'tile' : 'banner';
}

/** 搜索面板的分组胶囊(设计稿 `search()` 的 groups)→ 设计稿分类。 */
export const V2_SEARCH_GROUPS: ReadonlyArray<readonly [string, string | null]> = [
  ['全部', null], ['电子', 'slots'], ['视讯', 'live'], ['捕鱼', 'fish'], ['彩票', 'lottery'], ['体育', 'sports'],
];

type Playable = { code: string; href: string; maskLabel?: string | null };

/**
 * `?play=<code>` 回到大厅时去哪。**只在本租户目录里查**(`catalog` 由页面服务端按 Host 租户取):
 * 查到、没遮罩(维护中 / 疑似退市不让进)、落点是站内路径 → 这一款的 `href`;其余一律 null(照常显示大厅)。
 * 地址一个字都不从参数拼 —— 参数只用来在目录里**找**。
 */
export function v2PlayHref(catalog: ReadonlyArray<Playable>, code: unknown): string | null {
  if (typeof code !== 'string' || code.length === 0 || code.length > 200) return null;
  const hit = catalog.find((g) => g.code === code);
  if (!hit || hit.maskLabel) return null;
  if (!hit.href.startsWith('/') || hit.href.startsWith('//') || hit.href.startsWith('/\\')) return null;
  return hit.href;
}

/** 未登录点游戏:去登录,登录后回到本大厅并带上这一款(大厅服务端再判一次)。 */
export function v2PlayLoginHref(cat: string, code: string): string {
  return v2LoginHref(`/v2/games/${cat}?play=${encodeURIComponent(code)}`);
}

/** 宽屏每页几款(设计稿 `pcResults` 每页 30)。 */
export const V2_WIDE_PAGE = 30;
/** 手机滚到底续取时每次几款(与平台 `BROWSE_PAGE_SIZE` 同值,首屏也是这么多)。 */
export const V2_MOBILE_PAGE = 60;
/** 搜索面板一次取几款(接口上限 120)。 */
export const V2_SEARCH_LIMIT = 120;

/** `GET /api/games/browse` 的地址(参数原样交给接口,接口按 Host 定租户)。 */
export function v2BrowseUrl(p: { hall?: string | null; sub?: string | null; q?: string | null; offset?: number; limit?: number }): string {
  const sp = new URLSearchParams();
  if (p.hall) sp.set('hall', p.hall);
  if (p.sub) sp.set('sub', p.sub);
  if (p.q) sp.set('q', p.q);
  if (p.offset) sp.set('offset', String(p.offset));
  if (p.limit) sp.set('limit', String(p.limit));
  const qs = sp.toString();
  return qs ? `/api/games/browse?${qs}` : '/api/games/browse';
}

/** 宽屏分页条显示哪几个页码(设计稿全列;厅里上千款时会排出几十个,这里取当前页前后共至多 9 个)。 */
export function v2PageWindow(page: number, count: number, span = 9): number[] {
  if (count <= 0) return [];
  const n = Math.min(span, count);
  const start = Math.max(0, Math.min(page - Math.floor(n / 2), count - n));
  return Array.from({ length: n }, (_, i) => start + i);
}
