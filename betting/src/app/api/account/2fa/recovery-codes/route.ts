import { z } from 'zod';
import { requireUser, requireUserEvenIfSiteSuspended, verifyPassword, isLocked, recordLoginFailure, clearLoginFailures } from '@/lib/auth';
import { verifyTotpStep } from '@/lib/totp';
import { prisma } from '@/lib/prisma';
import { issueRecoveryCodes, remainingRecoveryCodes, claimRecoveryCode } from '@/lib/recoveryCodes';
import { recoveryCodesLow } from '@/lib/recoveryCodeSpec';
import { securityNotice } from '@/lib/securityNotice';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { lockedRetryMessage, LOCK_HEAD } from '@/lib/lockNotice';
import { ipRateLimit } from '@/lib/rateLimit';
import { assertNotDemoAccount } from '@/lib/demoAccountGuard';

// 备用恢复码:查剩余 / 重新生成。
//
// **查询只回数量,永远不回明文** —— 明文只在生成那一次出现过。
// 一个能回读恢复码的接口等于把它降级成"再看一眼就好"的东西,那就不是应急凭证了。
export async function GET() {
  try {
    const user = await requireUserEvenIfSiteSuspended();
    // 演示账号是共享的:开着演示模式的站点上任何访客都能一键登录进来(PRD 2026-09-23-mobile-demo-panel §3.3)。
    await assertNotDemoAccount(user);
    if (!user.twoFactorEnabled) return jsonOk({ enabled: false, remaining: 0, low: false });
    const remaining = await remainingRecoveryCodes(user.id);
    return jsonOk({ enabled: true, remaining, low: recoveryCodesLow(remaining) });
  } catch (e) {
    return handleError(e);
  }
}

// 重新生成:**登录密码 + 第二凭证**(动态码或一个还没用过的恢复码)。
// 与关闭 2FA 同一档 —— 它同样是"把现有的一批凭证一次性作废"。
const schema = z.object({
  loginPassword: z.string().min(1).max(128),
}).and(z.union([
  z.object({ token: z.string().length(6) }),
  z.object({ recoveryCode: z.string().min(1).max(32) }),
]));

export async function POST(req: Request) {
  try {
    const rl = await ipRateLimit(req, 'recovery-codes', 10, 10 * 60 * 1000);
    if (!rl.ok) return jsonError('操作过于频繁,请稍后再试', 429);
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

    if ('token' in body) {
      const step = verifyTotpStep(user.twoFactorSecret, body.token);
      if (step === null) return jsonError('动态码错误');
      if (user.lastTotpStep != null && step <= user.lastTotpStep) return jsonError('动态码已使用,请等待下一个', 401);
      await prisma.user.update({ where: { id: user.id }, data: { lastTotpStep: step } });
    } else if (!(await claimRecoveryCode(user.id, body.recoveryCode))) {
      return jsonError('备用恢复码不正确或已被使用');
    }

    const codes = await issueRecoveryCodes(user.id);
    await writeAudit({ tenantId: user.tenantId, actorLabel: user.username, action: '2fa.recovery_codes.regenerate', targetType: 'user', targetId: user.id });
    void securityNotice('recovery_codes_regenerated', { tenantId: user.tenantId, userId: user.id });
    return jsonOk({ recoveryCodes: codes });
  } catch (e) {
    return handleError(e);
  }
}
