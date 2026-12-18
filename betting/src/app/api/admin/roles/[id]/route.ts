import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { operatorPermissions } from '@/lib/adminSession';
import { writeAudit } from '@/lib/audit';
import { TENANT_SUPER_ROLE_NAME, excessPermissions, roleEditableBy, permissionSummary } from '@/lib/permissions';
import { approverCountsAfter, countApproversByAction, loadApprovalConfig } from '@/lib/approvals';
import { canReduceApprovers } from '@/lib/approvalSpec';
import { jsonOk, jsonError, handleError } from '@/lib/api';

const updateSchema = z.object({
  name: z.string().min(1).max(40).optional(),
  permissions: z.array(z.string()).optional(),
});

// A role is manageable only within the caller's own org scope.
async function loadRoleInScope(id: string, ownerTenantId: string | null) {
  const role = await prisma.adminRole.findUnique({ where: { id } });
  if (!role) return null;
  if (role.tenantId !== ownerTenantId) return 'forbidden' as const;
  return role;
}

export async function PUT(req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator, isPlatform } = await adminScope('operators.manage');
    const role = await loadRoleInScope(params.id, operator.tenantId);
    if (role === null) return jsonError('角色不存在', 404);
    if (role === 'forbidden') return jsonError('无权操作', 403);
    if (role.name === TENANT_SUPER_ROLE_NAME) return jsonError('“超级管理员”为系统角色,权限不可修改', 403);

    const parsed = updateSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');

    // 授予边界 · **严格口径**(2026-09-01 盘点 #3,用户拍板)。
    //
    // ① 角色里只要有一条你给不出的权限,**整个不给编辑**(包括只改名字)——
    //    编辑表单会全量回填该角色现有权限,"只改名字"也会连带提交越权项;
    //    与其做字段差分,不如在入口就说清楚。界面同步把编辑按钮置灰。
    const mine = operatorPermissions(operator);
    const editable = roleEditableBy(role.permissions, mine, isPlatform);
    if (!editable.ok) {
      return jsonError(
        `该角色含你不具备的权限(${permissionSummary(editable.blocking)}),请由超级管理员修改`,
        403,
      );
    }
    // ② 新提交的权限同样不得越权。**报错而不是静默过滤** —— 下面防锁死那道闸
    //    读的正是这个数组,被悄悄滤掉的 `approvals.review` 会让它按错误的人数计算。
    if (parsed.data.permissions !== undefined) {
      const excess = excessPermissions(parsed.data.permissions, mine, isPlatform);
      if (excess.length) {
        return jsonError(`你不能授予自己没有的权限:${permissionSummary(excess)}`, 403);
      }
    }

    const data: { name?: string; permissions?: string[] } = {};
    if (parsed.data.name !== undefined) data.name = parsed.data.name;
    if (parsed.data.permissions !== undefined) data.permissions = [...new Set(parsed.data.permissions)];

    // 防锁死第四个入口:把 approvals.review 从角色里拿掉,会让它下面所有人不再是审批人。
    if (role.tenantId && data.permissions !== undefined) {
      const cfg = await loadApprovalConfig(role.tenantId);
      // **传新权限数组,不传「还给不给审批权」的结论** —— 批准权限按动作配(T14),
      // 这里先判一次「是不是还给 approvals.review」的话,别的动作换了权限就算漏。
      const after = await approverCountsAfter(role.tenantId, {
        roleId: role.id, rolePermissions: data.permissions,
      });
      // 改前那一份:固定开启的那几类要拿它判「是不是**这一次**把它弄坏的」(T15)。
      const before = await countApproversByAction(role.tenantId);
      const check = canReduceApprovers(cfg, after, before);
      if (!check.ok) return jsonError(check.reason!, 400);
    }

    await prisma.adminRole.update({ where: { id: role.id }, data });
    await writeAudit({
      tenantId: operator.tenantId, actorLabel: operator.email,
      action: 'role.update', targetType: 'role', targetId: role.id,
    });
    return jsonOk({ updated: true });
  } catch (e) {
    return handleError(e);
  }
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator, isPlatform } = await adminScope('operators.manage');
    const role = await loadRoleInScope(params.id, operator.tenantId);
    if (role === null) return jsonError('角色不存在', 404);
    if (role === 'forbidden') return jsonError('无权操作', 403);
    if (role.name === TENANT_SUPER_ROLE_NAME) return jsonError('“超级管理员”为系统角色,不可删除', 403);

    // **删除走与编辑同一道闸**(2026-09-01 实机补):严格口径下"比自己权限大的角色不给编辑",
    // 而删除比编辑更不可逆 —— 两套规矩会长成「你改不了它,但你能删了它」。
    // 原有的 `inUse > 0` 只挡住"有人在用"的角色,没人用的模板角色(风控/客服/营销)照样删得掉。
    const del = roleEditableBy(role.permissions, operatorPermissions(operator), isPlatform);
    if (!del.ok) {
      return jsonError(`该角色含你不具备的权限(${permissionSummary(del.blocking)}),请由超级管理员删除`, 403);
    }

    const inUse = await prisma.operator.count({ where: { roleId: role.id } });
    if (inUse > 0) return jsonError('该角色仍被操作员使用,无法删除', 409);

    await prisma.adminRole.delete({ where: { id: role.id } });
    await writeAudit({
      tenantId: operator.tenantId, actorLabel: operator.email,
      action: 'role.delete', targetType: 'role', targetId: role.id,
    });
    return jsonOk({ deleted: true });
  } catch (e) {
    return handleError(e);
  }
}
