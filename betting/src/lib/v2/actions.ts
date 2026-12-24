// 设计稿 `data-action` → /v2 行为的**公共分派表**(T02)。纯函数、无 IO。
//
// 设计稿模板转成 TSX 时 `data-action="…"` 原样保留,点击由外壳的公共件统一接(`V2Surfaces` 的委托监听),
// 页面单不再自己写一份路由表。这里只管「全站通用」的动作:
//   · 导航:home / games/<类> / offers / login / register / account
//   · 已接真页面的入口(`./entries.ts`,唯一一处)—— 最先查;
//   · 「暂未开放」:`info/<名称>`(名称表在 `./comingSoon.ts`,唯一一处)与首批未做的「充值」入口
// 页面私有的动作(search、vendor/*、offer-detail/* …)返回 `{ kind: 'page' }`,由页面自己注册处理。
// 「收回额度」`recover` 登记在 `./comingSoon.ts` 的 `COMING_SOON_ACTIONS`,经上面的 `comingSoonFor` 弹「暂未开放」(D-673 ③,P4 起)。

import { COMING_SOON_TEXT, comingSoonFor } from './comingSoon';
import { isV2MemberEntry, v2EntryHref } from './entries';
import { V2_HOME, v2LoginHref } from './nextPath';

/** 游戏大厅分类(设计稿 `names` 的键;fish-db 是捕鱼的第二个厅)。 */
export const V2_GAME_CATEGORIES: readonly string[] = ['lottery', 'slots', 'live', 'sports', 'fish', 'fish-db', 'chain'];

export type V2ActionTarget =
  | { kind: 'href'; href: string }
  | { kind: 'comingSoon'; title: string; text: string }
  | { kind: 'page' };

/**
 * 一个公共动作该干什么。`member` = 当前是否已登录(外壳从服务端拿到的会话)。
 * 需登录的入口(个人中心)未登录时直接给 `/v2/login?next=…`;页面自身仍要在服务端再判一次(见写法说明)。
 */
export function v2ActionTarget(action: string, member: boolean): V2ActionTarget {
  const entry = v2EntryHref(action, member);
  if (entry) return { kind: 'href', href: entry };
  const soon = comingSoonFor(action);
  if (soon) return { kind: 'comingSoon', ...soon };
  // 充值 / 钱包充值还没接(T07 在 `./entries.ts` 各加一行,上面那步就先接走了):弹「暂未开放」。
  // 勘误(§7 Q11 二 2-1 · D-712):原先访客这里弹「请先登录」(D-673 ⑥)。D-706 #20 推翻了它 —— 访客点充值由外壳在公共分派之前
  // 直接带去登录(`common/shellActions.ts` 的 `v2GuestDepositHref`,口径只此一份),这一支从 X9 起走不到,已删。
  if (action === 'deposit' || action === 'wallet-deposit') return { kind: 'comingSoon', title: '充值', text: COMING_SOON_TEXT };
  if (action === 'home') return { kind: 'href', href: V2_HOME };
  if (action === 'offers') return { kind: 'href', href: `${V2_HOME}/offers` };
  if (action === 'login') return { kind: 'href', href: `${V2_HOME}/login` };
  if (action === 'register') return { kind: 'href', href: `${V2_HOME}/register` };
  if (action === 'account') {
    const me = `${V2_HOME}/me`;
    return { kind: 'href', href: member ? me : v2LoginHref(me) };
  }
  if (action.startsWith('games/')) {
    const cat = action.slice('games/'.length);
    if (V2_GAME_CATEGORIES.includes(cat)) return { kind: 'href', href: `${V2_HOME}/games/${cat}` };
  }
  return { kind: 'page' };
}

/** 底栏当前该高亮哪一项(按地址判;不认识的地址不高亮任何一项)。 */
export type V2DockKey = 'home' | 'games' | 'deposit' | 'offers' | 'account';

export function v2DockActive(pathname: string): V2DockKey | null {
  if (pathname === V2_HOME || pathname === `${V2_HOME}/`) return 'home';
  if (pathname === `${V2_HOME}/games` || pathname.startsWith(`${V2_HOME}/games/`)) return 'games';
  if (pathname === `${V2_HOME}/offers` || pathname.startsWith(`${V2_HOME}/offers/`)) return 'offers';
  if (pathname === `${V2_HOME}/me` || pathname.startsWith(`${V2_HOME}/me/`)) return 'account';
  if (isV2MemberEntry(pathname)) return 'account'; // 资金明细等二级页都从「我的」进
  return null;
}
