import { z } from 'zod';
import { DomainError } from '@/lib/domainError';
import { SUPER_DISABLE_REJECT } from '@/lib/operatorSecuritySpec';
import { requireOperator } from '@/lib/adminSession';
import { prisma } from '@/lib/prisma';
import { verifyTotpStep } from '@/lib/totp';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { ipRateLimit } from '@/lib/rateLimit';

const schema = z.object({ token: z.string().length(6) });

/** 超管自己关两步验证:拒绝(T36,PRD §3.3)。业务拒绝抛 `DomainError` 子类,不许裸 `Error`。 */
class SuperOperatorTwoFactorLocked extends DomainError {
  constructor() { super(SUPER_DISABLE_REJECT, 403); }
}

// 关闭同样要动态码 —— 否则拿到会话的人可以直接把这道闸关掉,等于没有。
export async function POST(req: Request) {
  try {
    const rl = await ipRateLimit(req, `admin-2fa-off`, 10, 10 * 60 * 1000);
    if (!rl.ok) return jsonError('验证过于频繁,请稍后再试', 429);
    const op = await requireOperator();
    // **超管不许自己关两步验证**(T36,PRD §3.3):强制绑定的前提是它关不掉 —— 否则「先绑一下、
    // 进去后台马上关掉」就让强制形同虚设。要换验证器,由另一位管理员在操作员管理页替他重置。
    // 只认 `isSuper` 列(与强制闸同一口径,见 `operatorSecuritySpec.mustBindTwoFactor`);非超管行为不变。
    // 放在动态码校验**之前**:被拒的人不该先被要求输码、再被告知「关不了」。
    if (op.isSuper) throw new SuperOperatorTwoFactorLocked();
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('请输入 6 位动态码');
    if (!op.twoFactorEnabled || !op.twoFactorSecret) return jsonError('两步验证未开启');
    const step = verifyTotpStep(op.twoFactorSecret, parsed.data.token);
    if (step === null) return jsonError('动态码错误');
    if (op.lastTotpStep != null && step <= op.lastTotpStep) return jsonError('动态码已使用,请等待下一个', 401);

    await prisma.operator.update({
      where: { id: op.id },
      data: { twoFactorEnabled: false, twoFactorSecret: null, lastTotpStep: step },
    });
    await writeAudit({
      tenantId: op.tenantId, actorLabel: op.email, action: 'admin.2fa.disable',
      targetType: 'Operator', targetId: op.id,
    });
    return jsonOk({ enabled: false });
  } catch (e) {
    return handleError(e);
  }
}
