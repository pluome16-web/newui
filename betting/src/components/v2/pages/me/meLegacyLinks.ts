// /v2「我的 · 数据概览」三列箭头去旧站哪一页(PRD `2026-12-21-v2-me-two-columns` §3.4;PO ⑧A · D-715 3A;实机清单 #26)。
// 地址只写在这一处(同优惠页 `V2_OFFERS_LEGACY_HREF` 做法),JSX 里只写动作名。纯常量,无 IO。
//
// · 实际盈亏 → `/account`:旧「我的数据」卡在账户总览页(`src/app/(member)/account/StatsCard.tsx`),手机与电脑同一页。
// · 返水返佣 → `/rebate`:PO 原话「旧返水页」字面(指挥官已定 1)。推广佣金 / 里程碑的旧页是 `/referral`,一个箭头只能去一处(PRD §10 接受)。
// · 彩金优惠 → `/bonus`:奖金中心,真实数据(PO 3A)。**`/records` 不许用** —— 那是写死假数据的演示页,
//   会把玩家从真实数字带到假数字(`promoRoutes.ts` 注释「只有演示数据,不代表真实账户」)。
//
// 跳法是**整页跳转**(`window.location.assign`,`MePage.tsx` 的 `legacy/` 处理):旧页在旧外壳里,软跳转不换根布局,
// 会丢旧站顶栏 / 底栏(T09b #17 实机截到过,优惠页同一做法)。

export const V2_ME_LEGACY_ACTION_PREFIX = 'legacy/';

/** 动作名(`data-action`)→ 旧站地址。键的顺序 = 页面三列的顺序。 */
export const V2_ME_LEGACY_HREF = {
  'legacy/profit': '/account',
  'legacy/rebate': '/rebate',
  'legacy/bonus': '/bonus',
} as const;

export type V2MeLegacyAction = keyof typeof V2_ME_LEGACY_HREF;

/** 动作名 → 地址;认不出的动作 = null(不跳)。 */
export function v2MeLegacyHref(action: string): string | null {
  return Object.prototype.hasOwnProperty.call(V2_ME_LEGACY_HREF, action) ? V2_ME_LEGACY_HREF[action as V2MeLegacyAction] : null;
}
