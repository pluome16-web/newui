/**
 * 活动发放申请的状态清单 —— **零依赖叶子模块**(与 `promoStates.ts` 同一处理)。
 *
 * 为什么单独一个文件:后台「活动审核」页是 `'use client'`,而判据层
 * `promoApplicationSpec.ts` 引了 `approvalSpec`(它的依赖链上有 `node:crypto`)——
 * 客户端组件引不进去(`test/clientBundleSafety.test.ts` 会红,那道守卫是一次生产停机换来的)。
 * 各抄一份 union 的形态正是「加一档状态、抄来的那几份静默漏掉」。
 *
 * **不许 import 任何东西。**
 */

/** 与 prisma enum `PromoApplicationStatus` 一一对应。**加一档就往这里加**。 */
export const PROMO_APPLICATION_STATUSES = [
  'PENDING',
  'SUBMITTED',
  'APPROVED',
  'REJECTED',
  'CANCELLED',
  'EXPIRED',
  'FAILED',
] as const;

export type PromoApplicationStatusKey = (typeof PROMO_APPLICATION_STATUSES)[number];

/**
 * 给运营看的文案。**写的是「这一档在这张表里是什么意思」,不是枚举值的字面意思**
 * (admin-design 那条:同一个枚举值在两张表里含义不同时,标签要各写各的)。
 */
export const PROMO_APPLICATION_STATUS_TEXT: Record<PromoApplicationStatusKey, string> = {
  PENDING: '待处理',
  SUBMITTED: '等第二个人批',
  APPROVED: '已发放',
  REJECTED: '已拒绝',
  CANCELLED: '玩家已撤回',
  EXPIRED: '超时作废',
  FAILED: '批了但没发出',
};

/** 还在途(占着「同一期只能有一张」那个位置)。 */
export function isApplicationInFlight(status: string): boolean {
  return status === 'PENDING' || status === 'SUBMITTED';
}

/**
 * 玩家卡片上那两颗按钮的文案。**放在这个零依赖叶子里,不放判据层** ——
 * 判据层引了 `approvalSpec`(依赖链上有 `node:crypto`),而按钮是 `'use client'` 组件,
 * 引进去当场打不进浏览器包(`test/clientBundleSafety.test.ts` 会红,那道守卫是一次生产停机换来的)。
 */
export const APPLY_CTA_TEXT = '申请领取';
export const APPLY_CANCEL_CTA_TEXT = '撤回申请';
