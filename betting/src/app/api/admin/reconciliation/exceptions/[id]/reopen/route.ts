import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { reopenException } from '@/lib/reconExceptions';
import { jsonOk, jsonError, handleError } from '@/lib/api';

/** 重开(原因必填,只对已关闭/已自愈的单子生效)。 */
const schema = z.object({ reason: z.string().min(1) });

export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('请填写重开原因');
    const row = await reopenException({
      tenantId: operator.tenantId!, exceptionId: params.id, actor: operator.id, actorLabel: operator.email,
      reason: parsed.data.reason,
    });
    return jsonOk({ status: row.status });
  } catch (e) {
    return handleError(e);
  }
}
