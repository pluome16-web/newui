import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireUserEvenIfSiteSuspended, verifyPassword, hashPassword, isLocked, recordLoginFailure, clearLoginFailures } from '@/lib/auth';
import { getCurrentSessionId, revokeOtherSessions } from '@/lib/session';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { lockedRetryMessage, LOCK_HEAD } from '@/lib/lockNotice';
import { securityNotice } from '@/lib/securityNotice';
import { ipRateLimit } from '@/lib/rateLimit';
import { assertNotDemoAccount } from '@/lib/demoAccountGuard';

const schema = z.object({
  current: z.string().min(1).max(128),
  next: z.string().min(8, '新密码至少 8 位').max(128, '新密码过长'),
});

export async function POST(req: Request) {
  try {
    const rl = await ipRateLimit(req, `pwd`, 5, 10 * 60 * 1000);
    if (!rl.ok) return jsonError('修改密码过于频繁,请稍后再试', 429);
    // 本站停用时也能改:余额还在站里,玩家得能保住账号(理由见 auth.ts)。
    const user = await requireUserEvenIfSiteSuspended();
    // 演示账号是共享的:开着演示模式的站点上任何访客都能一键登录进来(PRD 2026-09-23-mobile-demo-panel §3.3)。
    await assertNotDemoAccount(user);
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0].message);

    const dbUser = await prisma.user.findUnique({ where: { id: user.id } });
    if (!dbUser) return jsonError('用户不存在');

    // ── 账号级失败锁定(2026-08-30 用户拍板)────────────────────────────────
    // 这里验的是**登录密码**,和登录页验的是同一个东西,所以用同一套计数器
    // (`failedLoginCount` / `lockedUntil`):在这个接口上猜密码会连带锁住登录。
    //
    // 为什么上面那道 IP 限流不够 —— `rateLimit.ts` 自己写着两句:
    // ① IP 桶只是 defense-in-depth,**真正抗 XFF 伪造的是这套按账号锁定**;
    // ② 限流在数据库出错时 **fail-open**(放行)。
    // 于是改造之前,这个接口是全站唯一「验密码却不数账号失败次数」的地方之一:
    // 会话被盗的人可以在这里慢慢猜登录密码,猜中就能改密码 → 改支付密码 → 立即提现
    //(改密码不写 `passwordResetAt`,所以不触发 24 小时提现冷静期 —— 那是有意的设计,
    // 理由是「他本来就在账户里」,而这个前提恰好被会话盗用打破)。
    //
    // 不新增骚扰面:调这个接口要先有会话,而有会话的人已经在账号里了。
    if (isLocked(dbUser.lockedUntil)) {
      return jsonError(lockedRetryMessage(LOCK_HEAD.password, dbUser.lockedUntil, new Date()), 429);
    }
    if (!(await verifyPassword(parsed.data.current, dbUser.passwordHash))) {
      await recordLoginFailure(dbUser);
      return jsonError('当前密码错误', 401);
    }
    // 验过了就把上一轮的失败计数清掉 —— 刚证明过身份的人不该还被挡在登录门外。
    await clearLoginFailures(dbUser);

    await prisma.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(parsed.data.next) } });
    // 改完密码把别的设备踢下线,保留当前这台。口径与玩家自己点「退出其他设备」共用
    // 同一个函数 —— 各写一遍时漏掉「保留当前」的那一处会把玩家自己也登出。
    await revokeOtherSessions(user.id, await getCurrentSessionId());
    await writeAudit({ tenantId: user.tenantId, actorLabel: user.username, action: 'user.password_change', targetType: 'user', targetId: user.id });
    void securityNotice('password_changed', { tenantId: user.tenantId, userId: user.id });
    return jsonOk({ changed: true });
  } catch (e) {
    return handleError(e);
  }
}
