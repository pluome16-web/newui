import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requirePermission } from '@/lib/adminSession';
import { platformHost } from '@/lib/adminHost';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// Platform-only: bind / unbind domains to a tenant. The player site resolves the
// tenant by request Host against these bindings.
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  try {
    await requirePermission('tenants.manage');
    const domains = await prisma.tenantDomain.findMany({
      where: { tenantId: params.id },
      orderBy: { createdAt: 'asc' },
    });
    return jsonOk({ domains: domains.map((d) => ({ id: d.id, host: d.host })) });
  } catch (e) {
    return handleError(e);
  }
}

const addSchema = z.object({
  host: z.string().min(1).max(120).regex(/^[a-z0-9.-]+$/, '域名只能含小写字母、数字、点、连字符'),
});

export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    const operator = await requirePermission('tenants.manage');
    const parsed = addSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0].message);
    const host = parsed.data.host.toLowerCase();

    const tenant = await prisma.tenant.findUnique({ where: { id: params.id } });
    if (!tenant) return jsonError('租户不存在', 404);

    // ── 平台后台专用域名不许绑给任何租户(2026-08-27 用户拍板)────────────────
    // 绑了不会造成越权(`adminHostContext` 先判 `host === PLATFORM_ADMIN_HOST`,
    // 平台身份优先,后台仍然只认平台运营),但**玩家侧的租户解析先查这张表** ——
    // 于是后台专用域名会开始对外提供这个租户的玩家站首页。
    // 而「别让租户运营从话术里发现平台后台存在」正是当初把域名分开的目的
    // (见 `lib/adminHost.ts` 顶部),这一绑等于把那个域名公开挂了出去。
    // 判据走 `platformHost()` 单源(它做了去端口/小写/trim),不在这里重读 env。
    if (host === platformHost()) {
      return jsonError('这是平台后台专用域名,不能绑给租户', 400);
    }

    const existing = await prisma.tenantDomain.findUnique({ where: { host } });
    if (existing) return jsonError('该域名已被绑定', 409);

    await prisma.tenantDomain.create({ data: { tenantId: tenant.id, host } });
    await writeAudit({
      tenantId: operator.tenantId, actorLabel: operator.email,
      action: 'tenant.domain_add', targetType: 'tenant', targetId: tenant.id, metadata: { host },
    });
    return jsonOk({ host });
  } catch (e) {
    return handleError(e);
  }
}

export async function DELETE(req: Request, { params }: { params: { id: string } }) {
  try {
    const operator = await requirePermission('tenants.manage');
    const host = (new URL(req.url).searchParams.get('host') || '').toLowerCase();
    if (!host) return jsonError('缺少 host 参数');

    const res = await prisma.tenantDomain.deleteMany({ where: { tenantId: params.id, host } });
    if (res.count === 0) return jsonError('未找到该域名', 404);
    await writeAudit({
      tenantId: operator.tenantId, actorLabel: operator.email,
      action: 'tenant.domain_remove', targetType: 'tenant', targetId: params.id, metadata: { host },
    });
    return jsonOk({ removed: true });
  } catch (e) {
    return handleError(e);
  }
}
