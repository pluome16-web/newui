// /v2 外壳自己接的几件事的**纯逻辑**(T09b;走查 #9 #15 #19 #21)。无 IO、不读浏览器值 —— 浏览器值由调用方传进来,
// 外壳(`V2Surfaces.tsx`)与页面只做接线。每个口径只在这里写一份:
//   · 头像(#9):手机首页、个人中心(两宽)、宽屏顶栏同一张图;
//   · 搜游戏(#15):不在大厅里点「搜索游戏」→ 进大厅并自动打开搜索面板;
//   · 返回(#19):没有站内历史时回 `/v2` 首页,不 `history.back()` 到站外 / 空白页;
//   · 分享(#21):复制 `location.origin + '/v2'` 并提示,侧栏与「我的」页同一份(外壳接 `share`,页面不再各写一份)。
// X9(D-706,走查 #20 #27)再加两件:
//   · 访客点充值(#20):与「我的」同口径 —— 直接去登录,登录后回到点的那一页;
//   · 隐藏余额(#27):遮挡与否只看外壳一份状态(`V2Surfaces` 的 `balanceHidden`),同屏每一处金额都经 `v2MaskMoney` 显示。

import { V2_ENTRIES } from '@/lib/v2/entries';
import { v2LoginHref } from '@/lib/v2/nextPath';

/** 玩家头像素材(#9)。取宽屏那份(顶栏 / 个人中心宽屏一直用它);设计稿手机「我的」页那张(`b3f65.webp`)不再用。 */
export const V2_AVATAR_FILE = '75878.webp';
export const V2_AVATAR_SRC = `/v2/assets/${V2_AVATAR_FILE}`;

// ── 搜游戏(#15)───────────────────────────────────────────────────────────

/** 进大厅时带上这个查询参数 = 大厅挂载后自动打开搜索面板(打开后大厅把它从地址栏摘掉)。 */
export const V2_SEARCH_PARAM = 'search';
/** 不在大厅时「搜索游戏」去哪:与底栏 / 侧栏「游戏」同一个厅(`games/slots`),带上自动打开搜索的参数。 */
export const V2_SEARCH_FALLBACK_HREF = `/v2/games/slots?${V2_SEARCH_PARAM}=1`;

/** 大厅地址栏的查询串(`location.search`)里是否要求自动打开搜索面板。 */
export function v2WantsSearch(search: string): boolean {
  return new URLSearchParams(search).get(V2_SEARCH_PARAM) === '1';
}

// ── 外壳兜底动作 ────────────────────────────────────────────────────────────

export type V2ShellAction = { kind: 'share' } | { kind: 'href'; href: string } | null;

/**
 * 外壳自己接的动作。`share` 由外壳统一接(**页面不许覆盖**,与「暂未开放」同一层:侧栏与「我的」页同一份);
 * `search` 只在**没有页面注册时**兜底(大厅注册了就由大厅就地开面板,外壳不插手)。其余返回 null。
 */
export function v2ShellAction(action: string, pageHandled: boolean): V2ShellAction {
  if (action === 'share') return { kind: 'share' };
  if (action === 'search' && !pageHandled) return { kind: 'href', href: V2_SEARCH_FALLBACK_HREF };
  return null;
}

// ── 分享(#21)─────────────────────────────────────────────────────────────

export const V2_SHARE_OK = '已复制本站地址,发给好友即可';
export const V2_SHARE_FAIL = '复制失败,请手动复制浏览器地址栏里的网址';

/** 分享出去的地址:本站 `/v2` 首页(不带账号信息、不带当前页)。`origin` = 点击时的 `location.origin`。 */
export function v2ShareUrl(origin: string): string {
  return `${origin.replace(/\/+$/, '')}/v2`;
}

/** 分享:写剪贴板(调用方传全站唯一出口 `copyText`),成功 / 失败各提示一句。 */
export async function v2Share(origin: string, copy: (text: string) => Promise<boolean>, notice: (msg: string) => void): Promise<void> {
  notice((await copy(v2ShareUrl(origin))) ? V2_SHARE_OK : V2_SHARE_FAIL);
}

// ── 返回(#19)─────────────────────────────────────────────────────────────

/**
 * 页头「‹」该退回上一页,还是回 `/v2` 首页。
 * · `depth`:外壳挂载以来在站内前进了几步(前进 +1、浏览器后退 −1,外壳记);>0 = 身后肯定是站内页。
 * · 外壳挂载前的历史看 `referrer`:同源、且浏览器历史不止当前一条 → 是从本站别的页整页跳进来的,可以退。
 * 其余(新标签直接打开、从站外进来)一律回首页 —— `history.back()` 会退到空白页或别的网站。
 */
export function v2CanGoBack(o: { depth: number; referrer: string; origin: string; historyLength: number }): boolean {
  if (o.depth > 0) return true;
  if (o.historyLength <= 1 || !o.referrer) return false;
  try {
    return new URL(o.referrer).origin === o.origin;
  } catch {
    return false;
  }
}

// ── 访客点充值(#20,X9)───────────────────────────────────────────────────

/** 充值入口的动作名(底栏 / 首页用户卡 `deposit`,「我的」钱包 `wallet-deposit`)。 */
const DEPOSIT_ACTIONS: readonly string[] = ['deposit', 'wallet-deposit'];

/**
 * 访客点充值去哪(D-706 #20,依据验收 A6):与底栏「我的」同口径 —— 不弹「请先登录」,直接去 `/v2/login?next=<点的那一页>`,
 * 登录成功回到原处(`next` 由登录页过 `safeV2Next`,这里也先过一遍 `v2LoginHref`)。`here` = 点击时的 `pathname + search`。
 * 不是充值动作、或已登录 → null(已登录照旧由公共分派弹「暂未开放」)。
 * 充值接了真页面(`V2_ENTRIES` 里有这个动作)→ 也给 null:公共分派会带去登录,登录后到的是那张页面,不是原处(T01,D-765)。
 */
export function v2GuestDepositHref(action: string, member: boolean, here: string): string | null {
  if (member || !DEPOSIT_ACTIONS.includes(action) || V2_ENTRIES.has(action)) return null;
  return v2LoginHref(here);
}

// ── 隐藏余额(#27,X9)─────────────────────────────────────────────────────

/** 余额遮挡时显示的点(设计稿 `balanceHidden ? '••••••'`)。原在 `pages/me/meView.ts`,X9 收归外壳(遮挡口径只此一份)。 */
export const V2_BALANCE_MASK = '••••••';

/**
 * 玩家自己的金额怎么显示(#27):`hidden`(外壳的 `balanceHidden`)为真 → 一律 `V2_BALANCE_MASK`,否则原样。
 * 同屏每一处金额(宽屏顶栏余额、钱包余额、实际盈亏、手机首页用户卡余额)都经这里,不各写一份三元。
 */
export function v2MaskMoney(text: string, hidden: boolean): string {
  return hidden ? V2_BALANCE_MASK : text;
}
