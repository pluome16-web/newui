import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireUserEvenIfSiteSuspended, verifyPassword, hashPassword, isLocked, recordLoginFailure, clearLoginFailures } from '@/lib/auth';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { lockedRetryMessage, LOCK_HEAD } from '@/lib/lockNotice';
import { securityNotice } from '@/lib/securityNotice';
import { ipRateLimit } from '@/lib/rateLimit';
import { assertNotDemoAccount } from '@/lib/demoAccountGuard';

// Set or change the payment password (a 6-digit PIN). Always authorized with the
// login password (defense in depth for the cashier).
const schema = z.object({
  loginPassword: z.string().min(1).max(128),
  newPin: z.string().regex(/^\d{6}$/, '支付密码为 6 位数字'),
});

export async function POST(req: Request) {
  try {
    const rl = await ipRateLimit(req, `paypwd`, 5, 10 * 60 * 1000);
    if (!rl.ok) return jsonError('操作过于频繁,请稍后再试', 429);
    const user = await requireUserEvenIfSiteSuspended();
    // 演示账号是共享的:开着演示模式的站点上任何访客都能一键登录进来(PRD 2026-09-23-mobile-demo-panel §3.3)。
    await assertNotDemoAccount(user);
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0].message);

    const dbUser = await prisma.user.findUnique({ where: { id: user.id } });
    if (!dbUser) return jsonError('用户不存在');

    // ── 账号级失败锁定(2026-08-30)。口径与 `account/password` 完全一致 ────────
    // 这里验的同样是**登录密码**(不是支付密码本身),所以用登录那套计数器,
    // 而不是 `paymentFailCount` —— 后者数的是「支付密码错了几次」,是另一件事。
    // 拿错了会让提现闸的锁定被这个接口的失败污染,反过来也一样。
    if (isLocked(dbUser.lockedUntil)) {
      return jsonError(lockedRetryMessage(LOCK_HEAD.password, dbUser.lockedUntil, new Date()), 429);
    }
    if (!(await verifyPassword(parsed.data.loginPassword, dbUser.passwordHash))) {
      await recordLoginFailure(dbUser);
      return jsonError('登录密码错误', 401);
    }
    await clearLoginFailures(dbUser);

    await prisma.user.update({
      where: { id: user.id },
      data: { paymentPasswordHash: await hashPassword(parsed.data.newPin) },
    });
    const wasSet = !!dbUser.paymentPasswordHash;
    await writeAudit({
      tenantId: user.tenantId, actorLabel: user.username,
      action: wasSet ? 'user.payment_pw_change' : 'user.payment_pw_set',
      targetType: 'user', targetId: user.id,
    });
    void securityNotice(wasSet ? 'payment_pw_changed' : 'payment_pw_set', { tenantId: user.tenantId, userId: user.id });
    return jsonOk({ set: true });
  } catch (e) {
    return handleError(e);
  }
}
