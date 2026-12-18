import 'server-only';
import { DomainError } from './domainError';
import { prisma } from './prisma';
import { isValidReferralCode, normalizeReferralCodeInput } from './referralCodeSpec';
import { newReferralCode } from './referralCodeGen';

/**
 * 推广码的**查找与换码**(查库的那一半)。口径在 `referralCodeSpec.ts`。
 *
 * - `findReferrerByCode`:注册接口与注册框的实时校验接口**共用**。各查一遍的形态是
 *   「框里说有效、提交时被拒」(或反过来),而两处代码单看都对。
 * - `ensureReferralCode`:把旧格式的码换成新格式(2026-09-11 PO 定「存量全部换」)。
 *   回填脚本与推广页懒更新共用 —— 与 `ensurePlayerNo` 同一个形状。
 */

/** 撞码重试上限。32^10 的空间里连撞几次几乎不可能;设上限是为了有个确定的失败点。 */
export const REFERRAL_CODE_MAX_TRIES = 4;

/**
 * 换码失败。走 `DomainError` 而不是裸 `Error`(后台规范「反馈」节 + 裸抛错基线锁):
 * 裸 `Error` 会被接口层当成未预期异常 → 500 + 一句与事实无关的「服务器错误」,
 * 而原因(找不到这个人 / 连撞几次码)被吞掉。
 */
export class ReferralCodeError extends DomainError {}

function isUniqueViolationOn(e: unknown, field: string): boolean {
  const err = e as { code?: string; meta?: { target?: unknown } } | null;
  if (err?.code !== 'P2002') return false;
  const target = err.meta?.target;
  return Array.isArray(target) ? target.includes(field) : String(target ?? '').includes(field);
}

/** 按玩家输入的码找**本租户**的推广人。格式不对直接返回 null,不查库。 */
export async function findReferrerByCode(tenantId: string, raw: string | null | undefined): Promise<{ id: string } | null> {
  const code = normalizeReferralCodeInput(raw);
  if (!isValidReferralCode(code)) return null;
  return prisma.user.findFirst({ where: { tenantId, referralCode: code }, select: { id: true } });
}

/**
 * 保证这个玩家的推广码是新格式;是就原样返回,不是就换一个并返回新码。
 *
 * **条件更新**:只换「此刻仍是旧码」的那一行。推广页被同时打开两次、或回填脚本与
 * 懒更新撞在一起时,只有一方换得成,另一方读回对方换好的码 —— 不会各换一个、
 * 让玩家先后看到两个不同的码。
 */
export async function ensureReferralCode(userId: string): Promise<string> {
  const cur = await prisma.user.findUnique({ where: { id: userId }, select: { referralCode: true } });
  if (!cur) throw new ReferralCodeError('换推广码失败:找不到这个账号');
  if (isValidReferralCode(cur.referralCode)) return cur.referralCode;

  for (let i = 0; i < REFERRAL_CODE_MAX_TRIES; i++) {
    const code = newReferralCode();
    try {
      const r = await prisma.user.updateMany({
        where: { id: userId, referralCode: cur.referralCode },
        data: { referralCode: code },
      });
      if (r.count === 1) return code;
      const again = await prisma.user.findUnique({ where: { id: userId }, select: { referralCode: true } });
      if (again && isValidReferralCode(again.referralCode)) return again.referralCode;
    } catch (e) {
      if (isUniqueViolationOn(e, 'referralCode')) continue; // 撞码,换一个
      throw e;
    }
  }
  throw new ReferralCodeError(`换推广码失败:连续 ${REFERRAL_CODE_MAX_TRIES} 次撞码,请稍后再试`);
}
