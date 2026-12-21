import { v2DockActive, type V2DockKey } from '@/lib/v2/actions';

/**
 * 背后挂着首页的认证页(X12 · D-712):手机、宽屏都一样 —— 登录 / 注册是盖在首页上的浮层
 * (手机 `V2AuthCover` + `HomeMobile behind`,宽屏 `#auth-layer` + `HomeWideBackdrop`,设计稿 `showAuth()` / `pcAuth()`)。
 * 名单只此一份:手机底栏(`Dock`)与宽屏侧栏(`PcFrame` 的 `sideState`)都经 `v2NavActive` 读它。
 *
 * 勘误(X12 · D-712):原先这份名单叫 `WIDE_HOME_BEHIND`、只在宽屏侧栏用,底栏在这两页**刻意不选中**「首页」(D-682,
 * 理由是手机登录卡放在 `#stage`、背后是空白,D-678 ①)。PO 答 §7 Q11 5①B 推翻了 D-678 ①:手机也盖在首页上,
 * 「两边刻意不同」的前提没了,按 D-682 写好的收敛条件合成这一份。
 */
export const V2_AUTH_HOME_BEHIND: readonly string[] = ['/v2/login', '/v2/register'];

/**
 * 导航(手机底栏 / 宽屏侧栏「首页 / 游戏」那一级)当前该选中哪一项:登录 / 注册页算「首页」(背后就是首页),
 * 其余一律取底栏那份按地址的判定 `v2DockActive`(D-670 ④)。
 */
export function v2NavActive(pathname: string): V2DockKey | null {
  return V2_AUTH_HOME_BEHIND.includes(pathname) ? 'home' : v2DockActive(pathname);
}
