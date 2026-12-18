import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireOperator, revokeOtherAdminSessions } from '@/lib/adminSession';
import { hashPassword, verifyPasswordOrBurn, isLocked, clearOperatorFailures } from '@/lib/auth';
import { failOperatorAttempt } from '@/lib/operatorLockAlert';
import { clientIp } from '@/lib/clientIp';
import { writeAudit } from '@/lib/audit';
import { persistentRateLimit } from '@/lib/rateLimit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { lockedRetryMessage, LOCK_HEAD } from '@/lib/lockNotice';

// 后台账号**自助改密**。2026-08-27 之前后台压根没有这条路 —— 改密只能由**别人**
// (有 `operators.manage` 的人)经 `PATCH /api/admin/operators/[id]` 代改,
// 而那条路又明确禁止改自己的账号。于是「平台开户时设的那个密码」永远换不掉。
//
// **不挂任何权限键**(与「我的账号安全」两步验证同一判据):每个能登进后台的人
// 都必须管得了自己这一份;挂上权限就会造出「有些操作员永远改不了自己的密码」的洞。
const schema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(8, '新密码至少 8 位').max(128),
});

export async function POST(req: Request) {
  try {
    const operator = await requireOperator();
    // 按**账号**限速,不按 IP:同一间办公室换密码不该互相拖累,而爆破的是某个账号。
    const rl = await persistentRateLimit(`admin-chpwd:${operator.id}`, 10, 10 * 60 * 1000);
    if (!rl.ok) return jsonError('尝试过于频繁,请稍后再试', 429);

    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0].message);
    const { currentPassword, newPassword } = parsed.data;

    // ── 账号级失败锁定(2026-08-30,「数同类」补的第三处)────────────────────
    // 上面那道限流是按账号的,已经比按 IP 好;但它**在数据库出错时 fail-open**,
    // 而这里验的是能进后台的那把钥匙。锁定落在 `Operator` 行上,与后台登录同一套 ——
    // 在这个接口上猜密码会连带锁住登录,反过来也一样。
    if (isLocked(operator.lockedUntil)) {
      return jsonError(lockedRetryMessage(LOCK_HEAD.password, operator.lockedUntil, new Date()), 429);
    }
    if (!(await verifyPasswordOrBurn(currentPassword, operator.passwordHash))) {
      // 锁号后果(审计 + 通知)与登录接口同一个函数,三个调用点只调它(T36)。
      await failOperatorAttempt(operator, { via: 'change_password', ip: clientIp(req.headers) });
      return jsonError('当前密码不正确', 401);
    }
    await clearOperatorFailures(operator);
    // 「改成和原来一样」= 强制改密被绕过,而界面会显示成功 —— 必须拦。
    if (currentPassword === newPassword) return jsonError('新密码不能与当前密码相同');

    await prisma.operator.update({
      where: { id: operator.id },
      data: { passwordHash: await hashPassword(newPassword), mustChangePassword: false },
    });
    // 别的会话全部踢掉,只留当前这个(理由见 `revokeOtherAdminSessions` 的注释)。
    const revoked = await revokeOtherAdminSessions(operator.id);

    await writeAudit({
      tenantId: operator.tenantId, actorLabel: operator.email,
      action: 'operator.password_change', targetType: 'operator', targetId: operator.id,
      metadata: { self: true, revokedSessions: revoked },
    });
    return jsonOk({ changed: true });
  } catch (e) {
    return handleError(e);
  }
}
