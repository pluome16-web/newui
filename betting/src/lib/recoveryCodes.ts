import 'server-only';
import { prisma } from './prisma';
import {
  generateRecoveryCodes, hashRecoveryCode, isValidRecoveryCodeShape, normalizeRecoveryCode,
} from './recoveryCodeSpec';
import type { Prisma } from '@prisma/client';

/**
 * 备用恢复码的**服务层**(查库、认领、发放)。口径在 `recoveryCodeSpec.ts`。
 *
 * 三条不许改的性质:
 * ① **明文只在生成那一次返回**,库里只有 sha256;
 * ② **认领用 `updateMany(where usedAt: null)` 判 `count === 1`**,不许先查后写;
 * ③ 关闭 2FA 时整批删除 —— 2FA 都没了,留着就是一个悬空的凭证。
 */

/** 发一批新码,并把该用户的旧码整批清掉。返回**明文**(只此一次)。 */
export async function issueRecoveryCodes(userId: string, tx?: Prisma.TransactionClient): Promise<string[]> {
  const db = tx ?? prisma;
  const codes = generateRecoveryCodes();
  // 先删后建放在同一个事务里:分开做的话,中间失败会让玩家两批码都用不了。
  const run = async (c: Prisma.TransactionClient) => {
    await c.twoFactorRecoveryCode.deleteMany({ where: { userId } });
    await c.twoFactorRecoveryCode.createMany({
      data: codes.map((code) => ({ userId, codeHash: hashRecoveryCode(userId, code) })),
    });
  };
  if (tx) await run(tx); else await prisma.$transaction(run);
  void db;
  return codes;
}

/** 还剩几个没用。安全中心显示它,低于阈值时提示重新生成。 */
export async function remainingRecoveryCodes(userId: string): Promise<number> {
  return prisma.twoFactorRecoveryCode.count({ where: { userId, usedAt: null } });
}

/**
 * 认领一个恢复码。成功返回 true(那个码当场作废)。
 *
 * **并发口径与 `completeReset` 同源**:用 `updateMany` 带 `usedAt: null` 条件去认领,
 * 只有拿到 `count === 1` 的那一次算赢。先查后写的话,两个并发登录都会看到"还没用",
 * 于是**同一个恢复码被用两次**,而两次都返回成功 —— 这正是我们要挡住的。
 */
export async function claimRecoveryCode(userId: string, raw: string): Promise<boolean> {
  const code = normalizeRecoveryCode(raw);
  // 形态不对就直接否,别去查库 —— 省一次查询,也不给「查得到 vs 查不到」留时间差。
  if (!isValidRecoveryCodeShape(code)) return false;
  const r = await prisma.twoFactorRecoveryCode.updateMany({
    where: { userId, codeHash: hashRecoveryCode(userId, code), usedAt: null },
    data: { usedAt: new Date() },
  });
  return r.count === 1;
}

/** 关闭 2FA 时整批清掉。 */
export async function dropRecoveryCodes(userId: string, tx?: Prisma.TransactionClient): Promise<void> {
  await (tx ?? prisma).twoFactorRecoveryCode.deleteMany({ where: { userId } });
}
