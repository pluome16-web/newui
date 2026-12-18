import 'server-only';
import type { Prisma } from '@prisma/client';

// 对账页「充值长时间确认中」异常线的判定,与 `payoutStuck.ts` 对称放置(2026-09-26 T27b 第 2 条:
// 原是 `src/app/api/admin/reconciliation/funds/route.ts` 的局部变量,抽出来让路由与 E2E 调同一份)。
//
// ⚠️ 这条线的计时锚是 `updatedAt`,前提是写入侧「确认数没变就不写库」
// (`deposits.ts` `creditCryptoTransfer` 的 CONFIRMING 分支,D-487):否则扫链每轮都刷新
// `updatedAt`,这条线在真卡住时反而算不出来(T27a 实证)。

/** 对账页/E2E 共用的判定;`route.ts` 用它算出 where 之后同时喂给 findMany 与 count。 */
export function longConfirmingWhere(tenantFilter: { tenantId?: string }, olderThan: Date): Prisma.DepositOrderWhereInput {
  return { ...tenantFilter, status: 'CONFIRMING' as const, updatedAt: { lt: olderThan } };
}
