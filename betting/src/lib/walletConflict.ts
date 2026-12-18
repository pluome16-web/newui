import 'server-only';
import { prisma } from './prisma';

/**
 * **无缝钱包撞交易号时该怎么判 —— 全站唯一一份判定。**
 *
 * `(provider, txRef)` 是**跨玩家**的唯一约束。别的玩家用过的交易号撞进来时,
 * 事务已整体回滚、一分没扣 —— 无条件把冲突当成功 = 告诉供应商「扣款成立」,
 * 玩家白嫖一注,而账目从头到尾都是平的、零报错。
 *
 * 判定只有两档:`own` = 自己的重复(幂等竞态落败)→ 返回**首次结果**;
 * `other` = 别人用过这个号 → **必须拒绝**,绝不能装成功。
 *
 * ⚠️ 2026-08-07 抽出来的理由:这段原来在两个钱包里各写三遍(共六处),
 * 而守卫**只扫 PP 那一个文件** —— 被当成范本的 cryptogame 反而没人盯。
 * 收成一处之后,第三家供应商照抄时不可能再漏,守卫也只需盯这一个函数。
 */
export type TxRefVerdict = 'own' | 'other';

/** 取数:本供应商 + 本租户 + 本玩家 的同号交易(**三重作用域,一个都不能少**)。 */
export function findOwnProviderTx(provider: string, tenantId: string, userId: string, txRef: string) {
  return prisma.providerTransaction.findFirst({ where: { provider, tenantId, userId, txRef } });
}

/** 判定(纯函数):查到了是自己的重复,查不到就是别人用过 —— 后者必须拒绝。 */
export function txRefConflictVerdict(own: { id: string } | null): TxRefVerdict {
  return own ? 'own' : 'other';
}
