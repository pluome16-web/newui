import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { releaseException } from '@/lib/reconExceptions';
import { jsonOk, jsonError, handleError } from '@/lib/api';

/** 放弃认领(原因必填,`releaseException` 自己也校验非空 —— 前端拦不是唯一的闸)。 */
const schema = z.object({ reason: z.string().min(1) });

export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('请填写放弃认领原因');
    const row = await releaseException({
      tenantId: operator.tenantId!, exceptionId: params.id, actor: operator.id, actorLabel: operator.email,
      reason: parsed.data.reason,
    });
    return jsonOk({ status: row.status });
  } catch (e) {
    return handleError(e);
  }
}
