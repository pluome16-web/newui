import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { hasPermission } from '@/lib/adminSession';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { listApplications, rejectApplication, submitApplicationApproval } from '@/lib/promoApplications';
import { parseFundsPage } from '@/lib/fundsListSpec';

// 「活动审核」页的读写口(批 3,PRD `2026-09-18-promo-p0-coverage.md` §3.3C)。
//
// **一律 tenantOnly**,与审批待办同一条口径:平台不参与租户的审核。
//
// 这里只有两个动作:「批准发放」把这张单**提交进统一审批闸**(钱不是这里发的),
// 「拒绝」就地落终态(不发钱的动作不必两个人点,否则队列只会堵死)。

export async function GET(req: Request) {
  try {
    const { operator } = await adminScope(undefined, { tenantOnly: true });
    if (!hasPermission(operator, 'marketing.manage')) return jsonError('无权查看活动审核', 403);
    const sp = new URL(req.url).searchParams;
    // 分页解析口径与资金列表同一个解析器 —— 认不出来回落第一页,每页上限 100。
    const { skip, take, page, pageSize } = parseFundsPage(sp.get('page'), sp.get('pageSize'));
    const data = await listApplications({
      tenantId: operator.tenantId!, status: sp.get('status'), skip, take,
    });
    return jsonOk({ ...data, page, pageSize });
  } catch (e) {
    return handleError(e);
  }
}

const actionSchema = z.object({
  action: z.enum(['submit', 'reject']),
  id: z.string(),
  reason: z.string().max(200).optional(),
});

export async function POST(req: Request) {
  try {
    const { operator } = await adminScope(undefined, { tenantOnly: true });
    if (!hasPermission(operator, 'marketing.manage')) return jsonError('无权处理活动审核', 403);
    const parsed = actionSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const { action, id, reason } = parsed.data;
    const tenantId = operator.tenantId!;

    if (action === 'reject') {
      // **原因必填,服务端校验**(空白也算空)——事后追责唯一能问的就是它。
      await rejectApplication({ tenantId, applicationId: id, operatorLabel: operator.email, reason: reason ?? '' });
      return jsonOk({ rejected: true });
    }
    const r = await submitApplicationApproval({
      tenantId, applicationId: id, operatorId: operator.id, operatorLabel: operator.email,
    });
    return jsonOk({ submitted: true, requiredCount: r.requiredCount });
  } catch (e) {
    return handleError(e);
  }
}
