// 「哪些地址是**下注沉浸页**」的唯一判定(与 `memberRoutes` 同一套路:一份判定,多处消费)。
//
// 消费方有两处,答案必须一致:
//   · `StickyChrome` —— 顶栏(品类条已并进、跑马灯 2026-09-13 已删)**桌面与移动都**隐藏
//     (2026-07-30 用户拍板:游戏页全沉浸,顶栏功能由页内 GameHeader + GameWallet 承接);
//   · `MobileTabBarClient` —— 底部 Tab 隐藏(沉浸下注,底部让给投注面板;此前已如此)。
//
// 判据是「玩家在下注」,不是「地址在 /games 底下」:
//   · `/games` 大厅、`/games/category/*` 厅内页、`/games/provider/*` 分厅页都是**浏览页**,
//     chrome 必须保留 —— 2026-07-26 曾因 `startsWith('/games/')` 误伤厅内页(手机进厅后
//     底部导航全部消失);2026-07-30 又查出分厅页(7-28 新增)漏在旧判据外,同一类伤。
//     收进单源后,新增浏览子路径只改这一处。
const BROWSE_SEGMENTS = new Set(['category', 'provider', 'launch']);

/** NFGG 原型要求保留手机品牌顶栏与底部导航的**自研对局页**(`/games/<code>`)。 */
export function isInhouseGamePath(pathname: string): boolean {
  const match = /^\/games\/([^/]+)$/.exec(pathname);
  return !!match && !BROWSE_SEGMENTS.has(match[1]);
}

/** NFGG **三方启动页**(`/games/launch/<code>`):手机用品牌顶栏与底部导航,桌面继续旧沉浸壳。 */
export function isProviderGamePath(pathname: string): boolean {
  return pathname.startsWith(PROVIDER_GAME_PREFIX) && pathname.length > PROVIDER_GAME_PREFIX.length;
}

/** 两类已按 NFGG 原型收口、**仅手机**恢复全局 chrome 的下注页。 */
export function isNfggMobileGamePath(pathname: string): boolean {
  return isInhouseGamePath(pathname) || isProviderGamePath(pathname);
}

/** 下注沉浸页:自研游戏详情(`/games/<code>`)、三方启动页(`/games/launch/<code>`)、
 *  营销小游戏页(`/minigames/<code>`,PRD 2026-09-19-minigames-wheel-chohan;
 *  列表页 `/minigames` 本身在优惠中心里,是浏览页,不算)。 */
export function isBettingPath(pathname: string): boolean {
  if (pathname.startsWith(PROVIDER_GAME_PREFIX)) return true;
  if (/^\/minigames\/[^/]+$/.test(pathname)) return true;
  const m = /^\/games\/([^/]+)$/.exec(pathname);
  return !!m && !BROWSE_SEGMENTS.has(m[1]);}

// ── 三方游戏页的余额轮询(2026-08-17 收进单源)────────────────────────────────
//
// **为什么这两个常量必须只有一份**:三方游戏跑在跨源 iframe 里,余额的其余三条刷新通道
// (`wallet:changed` 事件 / postMessage / window focus)对它**全部失效** —— 事件只有我方
// 页面会发,postMessage 是我方自定义协议真游戏方不会发,而玩家一直在同一个窗口里没离开过。
// 所以三方游戏页的余额**只能靠轮询**,这是 2026-07-29 实机(连下 32 注顶栏纹丝不动)加的。
//
// 而它次日就被架空了:2026-07-30 下注页全沉浸、顶栏整体隐藏,余额改由页内 `GameWallet`
// 承接 —— 轮询留在了不再渲染的 `BalanceCapsule` 里,`GameWallet` 用的正是那三条够不着的
// 通道之一。守卫当时只钉了 `BalanceCapsule` 这个**文件**,所以它一直是绿的,而玩家看到的
// 数字从进游戏起就冻住了。2026-08-17 cryptogame 演示环境实机复现。
//
// 判定放在这里而不是各组件里:两个余额落点共用同一份答案,新增第三个落点也不会漏。
export const PROVIDER_GAME_PREFIX = '/games/launch/';

/** 三方游戏页的余额轮询间隔。10s:玩家一局通常十几秒,慢于此就会看到明显滞后的数字。 */
export const PROVIDER_POLL_MS = 10_000;

/** 这一页的余额需要轮询吗?(= 是不是跑在跨源 iframe 里的三方游戏页) */
export function needsBalancePoll(pathname: string | null | undefined): boolean {
  return (pathname ?? '').startsWith(PROVIDER_GAME_PREFIX);
}
