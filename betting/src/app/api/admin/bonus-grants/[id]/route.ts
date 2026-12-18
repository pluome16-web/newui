import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { writeRejectionAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { cancelGrant, BonusCancelError } from '@/lib/bonus';

// Revoke an active bonus grant (forfeit the locked bonus). Tenant-scoped.
//
// **原因必填 + 审计同事务**(2026-09-19,T19)。撤销奖金是**从玩家名下没收钱**的人工动作:
// · 原因在这里先拦一道(前端那颗置灰按钮直接打接口就绕过去了),服务层再判一次;
// · `bonus.cancel` 的成功审计**已经搬进没收事务**(`src/lib/bonus.ts#cancelGrant`),这里不再写 ——
//   事务外写的那条,在「没收已提交、审计没落下」的窗口里会丢,而那一笔钱就没有任何痕迹。
// · 被拒的两类(原因为空 / 状态不对)各写一条 `bonus.cancel.rejected`:拒绝本身已经成立,
//   留痕走尽力而为版本,写不进去不该把拒绝变成 500。
const BODY = z.object({ reason: z.string().max(300).optional() });

export async function DELETE(req: Request, { params }: { params: { id: string } }) {
  // ⚠️ `adminScope` 留在 try 里面:它对无权限的请求是**抛出**的,搬到外面那一类会变成裸 500
  // 而不是「无权限」。操作员身份用一个外层变量接,给下面的被拒留痕用(未鉴权就没有身份可记)。
  let actor: { tenantId: string | null; email: string } | null = null;
  const rejected = (reason: string) => writeRejectionAudit({
    tenantId: actor?.tenantId ?? null, actorLabel: actor?.email ?? null,
    action: 'bonus.cancel', targetType: 'bonusGrant', targetId: params.id, reason,
  });
  try {
    const { operator } = await adminScope('marketing.manage', { tenantOnly: true });
    actor = { tenantId: operator.tenantId, email: operator.email };
    // body 可能是空的(老调用方 / 手滑)—— 解析不出来按「没填原因」处理,不当成 500。
    const parsed = BODY.safeParse(await req.json().catch(() => ({})));
    const reason = (parsed.success ? parsed.data.reason ?? '' : '').trim();
    if (!reason) {
      await rejected('请填写撤销奖金的原因');
      return jsonError('请填写撤销奖金的原因 —— 这是从玩家名下没收锁定奖金,事后追责只能靠它');
    }
    await cancelGrant(actor.tenantId!, params.id, { reason, actorLabel: actor.email });
    return jsonOk({ id: params.id });
  } catch (e) {
    if (e instanceof BonusCancelError) await rejected(e.message);
    return handleError(e);
  }
}
