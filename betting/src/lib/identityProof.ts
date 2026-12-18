import 'server-only';
import { prisma } from './prisma';
import { verifyPasswordOrBurn, recordPaymentFailure, clearPaymentFailures, isLocked, PAYMENT_LOCK_THRESHOLD, PAYMENT_LOCK_MS } from './auth';
import { verifyTotpStep } from './totp';
import { checkIdentityCode } from './emailVerify';
import { lockedRetryMessage, LOCK_HEAD } from './lockNotice';

/**
 * 「你是不是本人」的**统一判定**(2026-08-30)。
 *
 * ── 为什么要收成一处 ──────────────────────────────────────────────────────
 * 系统里已经有一套等价凭证的观念:找回密码就是「已验证邮箱 / 两步验证 / 支付密码,任选一条」。
 * 换绑邮箱第一步问的是**同一个问题**,所以不该再写第二套判定 ——
 * 各写一遍的形态是两处对"什么算证明了身份"的答案慢慢分叉,
 * 而分叉的那一天不会有任何东西报错。
 *
 * ⚠️ 它**只回答"是不是本人",不产出任何令牌**。找回密码那条线仍然只有
 * `passwordReset.recoverByCredential` 一个出口 —— 这里不许开第二个。
 *
 * ── 三条路各自的既有防护都要带着 ──────────────────────────────────────────
 * · TOTP:防重放游标 `lastTotpStep`(同一个 30 秒码用过即废)。
 *   少了它,偷看到一个码的人可以拿**同一个码**先换邮箱、再登录。
 * · 支付密码:账号级失败锁定(`paymentFailCount` / `paymentLockedUntil`)。
 *   它是静态 6 位数字,没有这道闸就是可以硬试的。
 * · 旧邮箱验证码:自己的 5 次上限与 10 分钟 TTL(见 `emailCodeSpec`)。
 */

export type IdentityProofKind = 'emailCode' | 'totp' | 'paymentPin';

export type IdentityProofResult = { ok: true } | { ok: false; message: string };

export async function verifyIdentity(args: {
  tenantId: string; userId: string; kind: IdentityProofKind; code: string; now?: Date;
}): Promise<IdentityProofResult> {
  const now = args.now ?? new Date();
  const user = await prisma.user.findFirst({
    where: { id: args.userId, tenantId: args.tenantId },
    select: {
      id: true, status: true, twoFactorEnabled: true, twoFactorSecret: true, lastTotpStep: true,
      paymentPasswordHash: true, paymentFailCount: true, paymentLockedUntil: true,
    },
  });
  if (!user || user.status !== 'ACTIVE') return { ok: false, message: '账号状态异常' };

  if (args.kind === 'emailCode') {
    const r = await checkIdentityCode(args.tenantId, args.userId, args.code, now);
    return r.ok ? { ok: true } : { ok: false, message: r.message };
  }

  if (args.kind === 'paymentPin') {
    // **不管设没设都跑一次 bcrypt**:少跑一次的话,"没设支付密码"会明显更快,
    // 而这个人已经登录了、我们并不需要对他隐藏什么 —— 但保持与找回那条路同一形状,
    // 免得两处行为不同、下一个人以为其中一处写错了。
    const okPin = await verifyPasswordOrBurn(args.code, user.paymentPasswordHash);
    if (!user.paymentPasswordHash) return { ok: false, message: '当前账号没有设置支付密码' };
    if (isLocked(user.paymentLockedUntil)) {
      return { ok: false, message: lockedRetryMessage(LOCK_HEAD.payment, user.paymentLockedUntil, now) };
    }
    if (!okPin) {
      const locked = await recordPaymentFailure(user);
      return {
        ok: false,
        // 锁定时长引常量动态算,别再写死分钟数(2026-09-22 PAYMENT_LOCK_MS 15→5 分钟时曾漏改此处的字面量)。
        message: locked ? `支付密码连续错误 ${PAYMENT_LOCK_THRESHOLD} 次,已临时锁定 ${PAYMENT_LOCK_MS / 60_000} 分钟。` : '支付密码不正确',
      };
    }
    await clearPaymentFailures(user);
    return { ok: true };
  }

  // ── TOTP ──────────────────────────────────────────────────────────────
  if (!user.twoFactorEnabled || !user.twoFactorSecret) return { ok: false, message: '当前账号没有开启两步验证' };
  const step = verifyTotpStep(user.twoFactorSecret, args.code, now.getTime());
  if (step == null) return { ok: false, message: '动态码不正确' };
  if (user.lastTotpStep != null && step <= user.lastTotpStep) {
    return { ok: false, message: '这个动态码已经用过了,请等待下一个(约 30 秒)' };
  }
  await prisma.user.update({ where: { id: user.id }, data: { lastTotpStep: step } });
  return { ok: true };
}
