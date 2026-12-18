import { z } from 'zod';
import { requireOperator } from '@/lib/adminSession';
import { prisma } from '@/lib/prisma';
import { verifyTotpStep } from '@/lib/totp';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { ipRateLimit } from '@/lib/rateLimit';

const schema = z.object({ token: z.string().length(6) });

export async function POST(req: Request) {
  try {
    const rl = await ipRateLimit(req, `admin-2fa-on`, 10, 10 * 60 * 1000);
    if (!rl.ok) return jsonError('验证过于频繁,请稍后再试', 429);
    const op = await requireOperator();
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('请输入 6 位动态码');
    if (!op.twoFactorSecret) return jsonError('请先获取密钥');
    if (op.twoFactorEnabled) return jsonError('两步验证已开启');
    const step = verifyTotpStep(op.twoFactorSecret, parsed.data.token);
    if (step === null) return jsonError('动态码错误');

    // 开启时就记下已用步长 —— 否则刚开启的这一个码在 30 秒内还能再用一次去做别的事。
    await prisma.operator.update({
      where: { id: op.id }, data: { twoFactorEnabled: true, lastTotpStep: step },
    });
    await writeAudit({
      tenantId: op.tenantId, actorLabel: op.email, action: 'admin.2fa.enable',
      targetType: 'Operator', targetId: op.id,
    });
    return jsonOk({ enabled: true });
  } catch (e) {
    return handleError(e);
  }
}
