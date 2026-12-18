import { adminScope } from '@/lib/adminScope';
import { getExceptionDetail } from '@/lib/reconExceptionList';
import { jsonOk, handleError } from '@/lib/api';

/** 差错单详情(T4):单 + 时间线(评论 + 系统事件)。 */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const detail = await getExceptionDetail(operator.tenantId!, params.id);
    return jsonOk(detail);
  } catch (e) {
    return handleError(e);
  }
}
