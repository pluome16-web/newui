import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { writeRejectionAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { grantByRuleInvocation, PromoInvocationError } from '@/lib/promoInvocationExecutor';

// 按一条 INVOCATION(手动发放)规则给指定用户发一笔(#217)。
//
// 权限取 `marketing.manage` —— 与旧 `grantManualBonus` 的调用点(bonus-grants 路由)同权限:
// 这是**发放动作**,不是激活 —— 规则必须已处于「生效中」才发得出来(执行器自查)。
// `tenantOnly`:平台不代租户发钱。
//
// opRef:后台可传按钮幂等 token → 免费获得防双击;缺省则每次新 key(MANUAL 本就弱幂等)。

const bodySchema = z.object({
  username: z.string().min(1).max(64),
  opRef: z.string().min(1).max(128).optional(),
}).strict();

export async function POST(req: Request, { params }: { params: { id: string } }) {
  // ⚠️ `adminScope` 留在 try 里面(无权限时它是**抛出**的,搬到外面会变成裸 500);
  // 操作员身份用一个外层变量接,给 catch 里的被拒留痕用 —— 没鉴权过就没有身份可记。
  let actor: { tenantId: string; email: string } | null = null;
  try {
    const { operator } = await adminScope('marketing.manage', { tenantOnly: true });
    const tenantId = operator.tenantId!;
    actor = { tenantId, email: operator.email };
    const parsed = bodySchema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? '参数错误', 400);

    // **审计同事务**(T19):`promo_rule.invoke_grant` 已搬进发放事务(执行器按 `audit` 参数写),
    // 路由不再自己写 —— 事务外那条在「发放已提交、审计没落下」的窗口里会丢。
    const res = await grantByRuleInvocation(
      tenantId, params.id, parsed.data.username.trim(), parsed.data.opRef,
      { actorLabel: operator.email },
    );
    return jsonOk(res);
  } catch (e) {
    if (e instanceof PromoInvocationError) {
      // 被拒也留痕(尽力而为,不改变拒绝本身):规则没生效 / 不满足条件 / 限领耗尽 / 预算不足。
      await writeRejectionAudit({
        tenantId: actor?.tenantId ?? null, actorLabel: actor?.email ?? null, action: 'promo_rule.invoke_grant',
        targetType: 'PromoRule', targetId: params.id, reason: e.message,
      });
      return jsonError(e.message, 400);
    }
    return handleError(e);
  }
}
