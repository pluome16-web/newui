import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { operatorPermissions } from '@/lib/adminSession';
import { roleEditableBy, permissionSummary } from '@/lib/permissions';
import { hashPassword } from '@/lib/auth';
import { writeAudit } from '@/lib/audit';
import { approverCountsAfter, countApproversByAction, loadApprovalConfig, type ApproverOverride } from '@/lib/approvals';
import { canReduceApprovers } from '@/lib/approvalSpec';
import { operatorManageMessage, operatorManageVerdict } from '@/lib/operatorSecuritySpec';
import { jsonOk, jsonError, handleError } from '@/lib/api';

/** 防锁死:任何会**减少审批人**的动作都要过这道闸。
 *  漏挂一个入口 = 那个入口能把租户锁死(闸开着而没人能批,提现与调额全线卡死,
 *  且平台代批已被产品否决,没有任何外部出口)。四个入口:
 *  审批配置 PUT / 操作员停用·删除 / 操作员改角色 / 角色改权限。
 *
 *  ⚠️ **门槛按动作逐类判**(T14,PRD §3.4 第 1 条):`approverCountsAfter` 给的是每一类各剩几个人,
 *  `canReduceApprovers` 逐类比「凑不凑得齐」——「总数够」不代表挡路的那一类有人批。
 *  override 描述的是**这次改了什么**(还在不在职 / 换成哪个角色),不是「改完还算不算审批人」:
 *  后者要调用方先把结论算出来一次,而那正是「设置时对、停用后错」的入口。 */
async function assertApproverFloor(tenantId: string, override: ApproverOverride): Promise<string | null> {
  const cfg = await loadApprovalConfig(tenantId);
  const after = await approverCountsAfter(tenantId, override);
  // 改前那一份:固定开启的那几类要拿它判「是不是**这一次**把它弄坏的」(T15)——
  // 本来就一个六合彩复核员都没有的租户,不该因此连停用一个无关账号都做不成。
  const before = await countApproversByAction(tenantId);
  const check = canReduceApprovers(cfg, after, before);
  return check.ok ? null : check.reason!;
}


const updateSchema = z.object({
  name: z.string().max(40).optional(),
  status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
  roleId: z.string().nullable().optional(),
  password: z.string().min(8).optional(),
});

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('operators.manage');
    const target = await prisma.operator.findUnique({ where: { id: params.id } });
    if (!target) return jsonError('操作员不存在', 404);
    // 三道闸:只管自己组织内的账号(平台 / 本租户)· 非超管不能动超管 · 不能改自己。
    // **判定住在纯层 `operatorManageVerdict`**(2026-09-20 T36):「替人重置两步验证」那条路由
    // 与这里共用它 —— 各写一遍的形态是某条路由悄悄放宽。顺序与文案与改造前逐字一致。
    const gate = operatorManageVerdict(operator, target);
    if (!gate.ok) return jsonError(operatorManageMessage(gate.block, 'edit'), gate.status);

    const parsed = updateSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const d = parsed.data;

    if (d.roleId) {
      const role = await prisma.adminRole.findUnique({ where: { id: d.roleId } });
      if (!role) return jsonError('角色不存在', 404);
      if (role.tenantId !== operator.tenantId) return jsonError('角色不在可管理范围', 403);
      // **改指派同样是授予权限**(2026-09-01 盘点 #3 · 第四扇门)。判据与建操作员一致。
      const grant = roleEditableBy(role.permissions, operatorPermissions(operator), operator.tenantId === null);
      if (!grant.ok) {
        return jsonError(
          `该角色含你不具备的权限(${permissionSummary(grant.blocking)}),你不能把它指派给别人`,
          403,
        );
      }
    }

    // 停用 / 改角色都可能让这个人不再是审批人 —— 闸开着时不许减到门槛以下。
    if (target.tenantId && (d.status === 'SUSPENDED' || d.roleId !== undefined)) {
      const blocked = await assertApproverFloor(target.tenantId, {
        operatorId: target.id,
        operatorActive: (d.status ?? target.status) !== 'SUSPENDED',
        ...(d.roleId !== undefined ? { operatorRoleId: d.roleId } : {}),
      });
      if (blocked) return jsonError(blocked, 400);
    }

    await prisma.operator.update({
      where: { id: target.id },
      data: {
        ...(d.name !== undefined ? { name: d.name } : {}),
        ...(d.status !== undefined ? { status: d.status } : {}),
        ...(d.roleId !== undefined ? { roleId: d.roleId } : {}),
        // 上面已禁止改自己的账号,所以走到这里的改密**一定是别人替你改的** → 首登强制改。
        ...(d.password ? { passwordHash: await hashPassword(d.password), mustChangePassword: true } : {}),
      },
    });
    // Changing role/password/status: revoke the operator's existing sessions.
    if (d.status === 'SUSPENDED' || d.password || d.roleId !== undefined) {
      await prisma.operatorSession.deleteMany({ where: { operatorId: target.id } });
    }
    await writeAudit({
      tenantId: operator.tenantId, actorLabel: operator.email,
      action: 'operator.update', targetType: 'operator', targetId: target.id,
      metadata: { fields: Object.keys(d) },
    });
    return jsonOk({ updated: true });
  } catch (e) {
    return handleError(e);
  }
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('operators.manage');
    const target = await prisma.operator.findUnique({ where: { id: params.id } });
    if (!target) return jsonError('操作员不存在', 404);
    if (target.tenantId !== operator.tenantId) return jsonError('无权操作', 403);
    if (target.isSuper) return jsonError('不能删除超级管理员', 403);
    if (target.id === operator.id) return jsonError('不能删除自己的账号', 400);

    if (target.tenantId) {
      const blocked = await assertApproverFloor(target.tenantId, { operatorId: target.id, operatorActive: false });
      if (blocked) return jsonError(blocked, 400);
    }

    await prisma.operator.delete({ where: { id: target.id } });
    await writeAudit({
      tenantId: operator.tenantId, actorLabel: operator.email,
      action: 'operator.delete', targetType: 'operator', targetId: target.id, metadata: { email: target.email },
    });
    return jsonOk({ deleted: true });
  } catch (e) {
    return handleError(e);
  }
}
