import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { operatorPermissions } from '@/lib/adminSession';
import { writeAudit } from '@/lib/audit';
import { TENANT_SUPER_ROLE_NAME, excessPermissions, grantablePermissions, permissionSummary } from '@/lib/permissions';
import { jsonOk, jsonError, handleError } from '@/lib/api';

export async function GET() {
  try {
    const { operator, accountScope, isPlatform } = await adminScope('operators.manage');
    const roles = await prisma.adminRole.findMany({
      where: accountScope,
      orderBy: { createdAt: 'asc' },
      include: { _count: { select: { operators: true } } },
    });
    return jsonOk({
      roles: roles.map((r) => ({
        id: r.id,
        name: r.name,
        tenantId: r.tenantId,
        permissions: r.permissions,
        operatorCount: r._count.operators,
      })),
      // **界面按它渲染**(2026-09-01 盘点 #3)。不给的话页面只能照整个权限目录画勾选框,
      // 运营勾一个自己给不出的、保存时才被拒 —— 那是"界面提供了服务端会拒绝的东西"。
      // 服务端仍然各自校验一遍(界面是体验,不是闸)。
      grantable: grantablePermissions(operatorPermissions(operator), isPlatform),
    });
  } catch (e) {
    return handleError(e);
  }
}

const createSchema = z.object({
  name: z.string().min(1).max(40),
  permissions: z.array(z.string()).default([]),
});

export async function POST(req: Request) {
  try {
    const { operator, isPlatform } = await adminScope('operators.manage');
    const parsed = createSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    if (parsed.data.name === TENANT_SUPER_ROLE_NAME) return jsonError('“超级管理员”为系统角色,不可手动创建', 400);

    // 授予边界(2026-09-01 盘点 #3):上界仍按侧分(平台可给 tenants.manage,租户不能),
    // **再交一次授予者自己持有的** —— 给不出自己没有的。判定在纯层 `permissions.ts`。
    //
    // **越权是报错,不是静默过滤**:静默丢弃是 C-03 那类「提交成功但值被吃掉」;
    // 而且界面已按 `grantablePermissions` 渲染,能走到这里的越权项要么是绕过界面,
    // 要么是界面漏了过滤 —— 两种都该说出来,不该悄悄咽下去。
    const excess = excessPermissions(parsed.data.permissions, operatorPermissions(operator), isPlatform);
    if (excess.length) {
      return jsonError(`你不能授予自己没有的权限:${permissionSummary(excess)}`, 403);
    }
    const permissions = [...new Set(parsed.data.permissions)];
    const tenantId = operator.tenantId; // null for platform

    const existing = await prisma.adminRole.findFirst({ where: { tenantId, name: parsed.data.name } });
    if (existing) return jsonError('同名角色已存在', 409);

    const role = await prisma.adminRole.create({ data: { tenantId, name: parsed.data.name, permissions } });
    await writeAudit({
      tenantId: operator.tenantId, actorLabel: operator.email,
      action: 'role.create', targetType: 'role', targetId: role.id, metadata: { name: role.name },
    });
    return jsonOk({ id: role.id });
  } catch (e) {
    return handleError(e);
  }
}
