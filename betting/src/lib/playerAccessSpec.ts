// 登录玩家的放行档位(纯函数,无 IO)。`auth.ts` 的两套取人函数都只认它的结论,判定只此一处。
//
// PO 2026-08-25:停用站点只关「进钱和玩钱」,留登录、看余额、申请提现(`tenant.ts`「租户停用语义」)。

/** `full` = 正常;`suspendedSite` = 本站停用,只放行 D-778 名单;`none` = 当未登录。 */
export type PlayerAccess = 'full' | 'suspendedSite' | 'none';

/** 只认这两个站点状态;别的状态、查不到租户 → `none`。玩家自己被停用 / 注销 → `none`。 */
export function playerAccessOf(userStatus: string, tenantStatus: string | null | undefined): PlayerAccess {
  if (userStatus !== 'ACTIVE') return 'none';
  if (tenantStatus === 'ACTIVE') return 'full';
  if (tenantStatus === 'SUSPENDED') return 'suspendedSite';
  return 'none';
}
