import { MEMBER_NAV } from './MemberMenu';

// 「哪些地址属于个人中心」的**唯一判定**。
//
// 有两处要问这个问题,而且答案必须一致:
//   · `MemberBackButton` —— 该不该显示返回箭头(子页要,`/account` 自己不要);
//   · `StickyChrome` —— 移动端该不该隐藏顶栏(2026-07-26 用户定:整个「我的」都隐藏)。
// 各写一份的话,新增一个个人中心页面时,大概率只想起改其中一处 ——
// 表现是「有返回箭头但顶栏还在」或者反过来,而两处单看都不像错。
//
// 判定源是导航表本身(`MEMBER_NAV`),不是手抄的地址清单:菜单加一项,这里自动跟上。
const EXTRA = ['/wallet/deposit', '/wallet/withdraw']; // 不占菜单位的两个动作页(入口在余额卡)

export const MEMBER_PATHS: ReadonlySet<string> = new Set([
  ...MEMBER_NAV.flatMap((g) => g.items.map((i) => i.href)),
  ...EXTRA,
]);

/** 个人中心的任意一页(含 `/account` 那张分组列表本身)。 */
export function isMemberPath(pathname: string): boolean {
  return MEMBER_PATHS.has(pathname);
}

/** 个人中心的二级页。`/account` 的 NFGG 返回首页按钮由页头显式开启,不混进二级页判定。 */
export function isMemberSubpage(pathname: string): boolean {
  return pathname !== '/account' && MEMBER_PATHS.has(pathname);
}
