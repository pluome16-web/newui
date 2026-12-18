import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { setExceptionParked } from '@/lib/reconExceptions';
import { jsonOk, jsonError, handleError } from '@/lib/api';

/**
 * 不明来款挂账 / 取消挂账(T12a,§4.6.1)。只许不明来款、只许待处理 / 处理中、原因必填、带版本号防并发;
 * 判定在 `reconExceptionSpec.parkRefusal`,留痕(时间线 + 审计)在服务层同事务写。租户只信会话。
 */
const schema = z.object({
  action: z.enum(['park', 'unpark']),
  reason: z.string().trim().min(1, '请填写原因').max(500),
  version: z.number().int().min(0).optional(),
});

export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? '参数错误');
    const row = await setExceptionParked({
      tenantId: operator.tenantId!, exceptionId: params.id, actor: operator.id, actorLabel: operator.email,
      reason: parsed.data.reason, action: parsed.data.action, expectedVersion: parsed.data.version,
    });
    return jsonOk({ status: row.status, parkedSince: row.parkedSince, version: row.version });
  } catch (e) {
    return handleError(e);
  }
}
