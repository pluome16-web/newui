import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { listOpenCircuitBreaks, decideCircuitBreak } from '@/lib/reconCircuitBreakActions';
import { circuitBreakDimensionLabel } from '@/lib/reconCircuitBreakSpec';

/**
 * 差错台熔断记录 · 放行 / 重跑(T8a 第③段)。GET 列本租户 OPEN 记录(横幅用);
 * POST 对一条记录选「放行」或「重跑」——权限 `recon.manage`,租户作用域只信会话,
 * 原子占用 + 审计见 `reconCircuitBreakActions.ts`,不走复核闸。
 */

export async function GET() {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const rows = await listOpenCircuitBreaks(operator.tenantId!);
    return jsonOk({
      items: rows.map((r) => ({
        id: r.id, dimension: r.dimension, dimensionLabel: circuitBreakDimensionLabel(r.dimension),
        windowDate: r.windowDate, candidateCount: r.candidateCount, threshold: r.threshold,
        trigger: r.trigger, createdAt: r.createdAt.toISOString(),
      })),
    });
  } catch (e) {
    return handleError(e);
  }
}

const postSchema = z.object({ id: z.string().min(1), action: z.enum(['release', 'rerun']) });

export async function POST(req: Request) {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const parsed = postSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? '参数错误');
    const result = await decideCircuitBreak({
      tenantId: operator.tenantId!, id: parsed.data.id, action: parsed.data.action,
      actor: operator.id, actorLabel: operator.email,
    });
    return jsonOk(result);
  } catch (e) {
    return handleError(e);
  }
}
