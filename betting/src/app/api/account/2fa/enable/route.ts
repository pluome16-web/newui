import { z } from 'zod';
import { requireUser, verifyPassword, isLocked, recordLoginFailure, clearLoginFailures } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { verifyTotp } from '@/lib/totp';
import { issueRecoveryCodes } from '@/lib/recoveryCodes';
import { securityNotice } from '@/lib/securityNotice';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { lockedRetryMessage, LOCK_HEAD } from '@/lib/lockNotice';
import { ipRateLimit } from '@/lib/rateLimit';
import { assertNotDemoAccount } from '@/lib/demoAccountGuard';

// 开启两步验证。
//
// **要登录密码**(2026-08-30 用户拍板)。改之前只要一个会话 —— 于是会话被盗的人
// 可以给受害者的账号绑上**自己的**验证器,受害者从那一刻起永久进不去
// (四条找回路径成功后都明确不解除 2FA,而后台也没有解除入口)。
// 这不是"多一道麻烦",是把一条账号接管路径堵上。
const schema = z.object({
  token: z.string().length(6),
  loginPassword: z.string().min(1).max(128),
});

export async function POST(req: Request) {
  try {
    const rl = await ipRateLimit(req, '2fa-on', 10, 10 * 60 * 1000);
    if (!rl.ok) return jsonError('验证过于频繁,请稍后再试', 429);
    const user = await requireUser();
    // 演示账号是共享的:开着演示模式的站点上任何访客都能一键登录进来(PRD 2026-09-23-mobile-demo-panel §3.3)。
    await assertNotDemoAccount(user);
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('请输入 6 位动态码与登录密码');
    if (!user.twoFactorSecret) return jsonError('请先获取密钥');
    if (user.twoFactorEnabled) return jsonError('两步验证已开启');

    // 密码校验带账号级失败锁定,与改密码那两个接口同一口径。
    if (isLocked(user.lockedUntil)) return jsonError(lockedRetryMessage(LOCK_HEAD.password, user.lockedUntil, new Date()), 429);
    if (!(await verifyPassword(parsed.data.loginPassword, user.passwordHash))) {
      await recordLoginFailure(user);
      return jsonError('登录密码错误', 401);
    }
    await clearLoginFailures(user);

    if (!verifyTotp(user.twoFactorSecret, parsed.data.token)) return jsonError('动态码错误');

    // 开启与发码在**同一个事务**里:分开做的话,中间失败会留下一个开了 2FA 却没有恢复码的账号 ——
    // 而那正好是这一批要消灭的那种"出不去的门"。
    const codes = await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { twoFactorEnabled: true } });
      return issueRecoveryCodes(user.id, tx);
    });

    await writeAudit({ tenantId: user.tenantId, actorLabel: user.username, action: '2fa.enable', targetType: 'user', targetId: user.id });
    void securityNotice('2fa_enabled', { tenantId: user.tenantId, userId: user.id });
    // **明文只在这一次出现**。之后任何接口都只回剩余数量。
    return jsonOk({ enabled: true, recoveryCodes: codes });
  } catch (e) {
    return handleError(e);
  }
}
