import { adminScope } from '@/lib/adminScope';
import { claimException } from '@/lib/reconExceptions';
import { jsonOk, handleError } from '@/lib/api';

export async function POST(_req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const row = await claimException({
      tenantId: operator.tenantId!, exceptionId: params.id, actor: operator.id, actorLabel: operator.email,
    });
    return jsonOk({ status: row.status, assigneeId: row.assigneeId });
  } catch (e) {
    return handleError(e);
  }
}
