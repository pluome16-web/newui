import { z } from 'zod';
import { requireUser, verifyPassword, isLocked, recordLoginFailure, clearLoginFailures } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { verifyTotpStep } from '@/lib/totp';
import { claimRecoveryCode, dropRecoveryCodes } from '@/lib/recoveryCodes';
import { securityNotice } from '@/lib/securityNotice';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { lockedRetryMessage, LOCK_HEAD } from '@/lib/lockNotice';
import { ipRateLimit } from '@/lib/rateLimit';
import { assertNotDemoAccount } from '@/lib/demoAccountGuard';

// 关闭两步验证。**登录密码 + 第二凭证**,第二凭证是动态码或一个备用恢复码。
//
// 两个字段**显式二选一**,不靠「哪个传了」推断 —— 与一键下线那个接口同一条判据:
// 靠形状/有无推断的写法,前端某次少传一个字段就会静默换一条分支。
const schema = z.object({
  loginPassword: z.string().min(1).max(128),
}).and(z.union([
  z.object({ token: z.string().length(6) }),
  z.object({ recoveryCode: z.string().min(1).max(32) }),
]));

export async function POST(req: Request) {
  try {
    const rl = await ipRateLimit(req, '2fa-off', 10, 10 * 60 * 1000);
    if (!rl.ok) return jsonError('验证过于频繁,请稍后再试', 429);
    const user = await requireUser();
    // 演示账号是共享的:开着演示模式的站点上任何访客都能一键登录进来(PRD 2026-09-23-mobile-demo-panel §3.3)。
    await assertNotDemoAccount(user);
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('请输入登录密码,以及动态码或备用恢复码');
    if (!user.twoFactorEnabled || !user.twoFactorSecret) return jsonError('两步验证未开启');
    const body = parsed.data;

    if (isLocked(user.lockedUntil)) return jsonError(lockedRetryMessage(LOCK_HEAD.password, user.lockedUntil, new Date()), 429);
    if (!(await verifyPassword(body.loginPassword, user.passwordHash))) {
      await recordLoginFailure(user);
      return jsonError('登录密码错误', 401);
    }
    await clearLoginFailures(user);

    // **用恢复码时不写 `lastTotpStep`**:那一列是 TOTP 的防重放游标,
    // 恢复码走的是自己的 `usedAt`,两套不要互相写。
    let step: number | null = null;
    if ('token' in body) {
      step = verifyTotpStep(user.twoFactorSecret, body.token);
      if (step === null) return jsonError('动态码错误');
      if (user.lastTotpStep != null && step <= user.lastTotpStep) return jsonError('动态码已使用,请等待下一个', 401);
    } else if (!(await claimRecoveryCode(user.id, body.recoveryCode))) {
      return jsonError('备用恢复码不正确或已被使用');
    }

    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { twoFactorEnabled: false, twoFactorSecret: null, ...(step != null ? { lastTotpStep: step } : {}) },
      });
      // 2FA 都没了,恢复码留着就是一个悬空的凭证。
      await dropRecoveryCodes(user.id, tx);
    });

    await writeAudit({ tenantId: user.tenantId, actorLabel: user.username, action: '2fa.disable', targetType: 'user', targetId: user.id });
    void securityNotice('2fa_disabled', { tenantId: user.tenantId, userId: user.id });
    return jsonOk({ enabled: false });
  } catch (e) {
    return handleError(e);
  }
}
