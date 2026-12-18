import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { reassignException } from '@/lib/reconExceptions';
import { jsonOk, jsonError, handleError } from '@/lib/api';

const schema = z.object({ newAssigneeId: z.string().min(1) });

export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('请选择转派对象');
    const row = await reassignException({
      tenantId: operator.tenantId!, exceptionId: params.id, actor: operator.id, actorLabel: operator.email,
      newAssigneeId: parsed.data.newAssigneeId,
    });
    return jsonOk({ status: row.status, assigneeId: row.assigneeId });
  } catch (e) {
    return handleError(e);
  }
}
