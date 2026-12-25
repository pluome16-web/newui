// /v2「入口 → 页面」的**唯一映射表**(战役 2026-12-24-v2-features T01)。纯函数、无 IO。
//
// 键 = 完整的 `data-action`:`info/<名称>`,或不带前缀的动作(充值 `deposit` / 钱包充值 `wallet-deposit`)。
// 公共分派 `./actions.ts` **先查这里,再查 `./comingSoon.ts`**。接一个新入口只做两件事:
//   ① 这里加一行;② 从 `comingSoon.ts` 删掉同名的那个(两张表都有 → `test/v2Entries.test.ts` 红)。
//
// `member: true` = 需登录:访客点了去 `/v2/login?next=<这一页>`。这只是省一跳,**页面自己仍要在服务端判**
// (`page.tsx` 里 `signedInHere()`,守卫同上)。需登录的这些页在底栏上算「我的」(充值页除外,它有自己那一格)。

import { V2_HOME, v2LoginHref } from './nextPath';

export type V2Entry = { href: string; member: boolean };

export const V2_ENTRIES: ReadonlyMap<string, V2Entry> = new Map([
  ['info/资金明细', { href: `${V2_HOME}/funds`, member: true }],
  ['info/盈亏报表', { href: `${V2_HOME}/report`, member: true }],
  ['info/投注记录', { href: `${V2_HOME}/bets`, member: true }],
  ['info/消息', { href: `${V2_HOME}/messages`, member: true }],
  ['info/公告', { href: `${V2_HOME}/messages?tab=notices`, member: true }],
  ['info/VIP特权', { href: `${V2_HOME}/vip`, member: true }],
  ['info/代理', { href: `${V2_HOME}/agency`, member: true }],
  ['info/忘记密码', { href: `${V2_HOME}/forgot-password`, member: false }],
  ['info/安全中心', { href: `${V2_HOME}/security`, member: true }],
  ['info/钱包管理', { href: `${V2_HOME}/addresses`, member: true }],
  ['info/提款', { href: `${V2_HOME}/withdraw`, member: true }],
  ['deposit', { href: `${V2_HOME}/deposit`, member: true }],
  ['wallet-deposit', { href: `${V2_HOME}/deposit`, member: true }],
]);

/** 「联系客服」已接入,但它不去任何一页、是就地打开面板,所以不在上面的表里:处理在外壳 `shell/V2Support.tsx`。 */
export const V2_SUPPORT_ACTION = 'info/联系客服';

/** 这个动作点了去哪;不在表里 → null。 */
export function v2EntryHref(action: string, member: boolean): string | null {
  const entry = V2_ENTRIES.get(action);
  if (!entry) return null;
  return entry.member && !member ? v2LoginHref(entry.href) : entry.href;
}

/** 地址是不是「需登录」的入口页(底栏选中「我的」用)。 */
export function isV2MemberEntry(pathname: string): boolean {
  for (const e of V2_ENTRIES.values()) {
    if (e.member && (pathname === e.href || pathname.startsWith(`${e.href}/`))) return true;
  }
  return false;
}
