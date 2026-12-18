import { adminScope } from '@/lib/adminScope';
import { viewCounts, listReconAssignees } from '@/lib/reconExceptionList';
import { jsonOk, handleError } from '@/lib/api';

/**
 * 差错台页签角标计数 + 转派候选人(T4)。与列表分开一个请求 —— 角标按「全集」算,
 * 不随当前筛选变化(admin-design「计数按全集算,不是按当前这一页」),各自刷新节奏不同。
 */
export async function GET() {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const [counts, assignees] = await Promise.all([
      viewCounts(operator.tenantId!, operator.id),
      listReconAssignees(operator.tenantId!, operator.id),
    ]);
    return jsonOk({ counts, assignees });
  } catch (e) {
    return handleError(e);
  }
}
