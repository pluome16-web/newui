import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requirePermission } from '@/lib/adminSession';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { bumpTenantCache } from '@/lib/tenantCache';

const schema = z.object({ status: z.enum(['ACTIVE', 'SUSPENDED']) });

// Platform-only: suspend / reactivate a tenant (channel).
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  try {
    const operator = await requirePermission('tenants.manage');
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');

    const tenant = await prisma.tenant.findUnique({ where: { id: params.id } });
    if (!tenant) return jsonError('租户不存在', 404);

    await prisma.tenant.update({ where: { id: tenant.id }, data: { status: parsed.data.status } });
    await bumpTenantCache().catch(() => {}); // 缓存失效(§3.3)
    await writeAudit({
      tenantId: operator.tenantId, actorLabel: operator.email,
      action: 'tenant.status', targetType: 'tenant', targetId: tenant.id, metadata: { status: parsed.data.status },
    });
    return jsonOk({ status: parsed.data.status });
  } catch (e) {
    return handleError(e);
  }
}
