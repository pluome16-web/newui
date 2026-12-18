import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { closeWithReview } from '@/lib/reconCloseReview';
import { jsonOk, jsonError, handleError } from '@/lib/api';

/**
 * 差错单关闭(T30 建路由,T4 起被差错台详情抽屉的「关闭」按钮真正调用)。
 * 批量关闭走 `../bulk`(同一个 `closeWithReview`,不另写判定)。
 */

// D-448:不追回金额不再是入参——请求体即便带 unrecoveredMinor/unrecoveredUsdCents,
// zod 也不解析、服务层也收不到,一律由 closeWithReview → closeException 在服务端取单上差额。
const schema = z.object({
  reason: z.string().min(1),
  note: z.string().min(1),
});

export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator: admin } = await adminScope('recon.manage', { tenantOnly: true });
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? '参数错误');
    const { reason, note } = parsed.data;
    const result = await closeWithReview({
      tenantId: admin.tenantId ?? '', exceptionId: params.id, reason, note,
      actor: admin.id, actorLabel: admin.email,
    });
    if (!result.closedDirectly) {
      // 与全站「pending: true」约定一致(见 withdrawals / deposit.manualCredit 等提交点)。
      return jsonOk({ pending: true, status: result.exception.status });
    }
    return jsonOk({ status: result.exception.status, closeReason: result.exception.closeReason });
  } catch (e) {
    return handleError(e);
  }
}
