import crypto from 'node:crypto';
import { referralCodeFrom } from './referralCodeSpec';

/**
 * 推广码的**生成**(不查库)。口径在 `referralCodeSpec.ts`,换码与重试在 `referralCode.ts`。
 *
 * 单独一个文件的理由与 `playerNoGen.ts` 相同:`prisma/seed.ts` 用自己的 PrismaClient,
 * 不该被拖进 `src/lib/prisma` 那条引用链;而生成规则必须只有一处 —— seed 自己写一份随机数的话,
 * 库里会混着两种形态的码,而没人看得出来。
 *
 * ⚠️ 本文件含 `node:crypto`,**客户端组件不许引它**(注册框只引纯口径 `referralCodeSpec`)。
 * `test/clientBundleSafety.test.ts` 从每个 `'use client'` 出发走引用闭包,会挡住。
 */
export function newReferralCode(): string {
  // 加密级随机源。**不要用 `Math.random`** —— 可预测的码 = 可枚举的推广人。
  return referralCodeFrom((n) => crypto.randomInt(n));
}
