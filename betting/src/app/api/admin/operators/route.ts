import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { operatorPermissions } from '@/lib/adminSession';
import { roleEditableBy, permissionSummary } from '@/lib/permissions';
import { hashPassword } from '@/lib/auth';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { normalizeOperatorEmail } from '@/lib/identitySpec';

export async function GET() {
  try {
    const { accountScope } = await adminScope('operators.manage');
    const operators = await prisma.operator.findMany({
      where: accountScope,
      orderBy: { createdAt: 'desc' },
      include: { role: { select: { id: true, name: true } } },
    });
    return jsonOk({
      operators: operators.map((o) => ({
        id: o.id,
        email: o.email,
        name: o.name,
        status: o.status,
        isSuper: o.isSuper,
        twoFactorEnabled: o.twoFactorEnabled,
        // 只读(2026-09-21 T-tw78 #15):列表页要看得出账号此刻是不是被锁定,不带解锁能力 ——
        // 解锁按钮明确排除在这一单之外,进 roadmap 任务池。
        lockedUntil: o.lockedUntil,
        role: o.role ? { id: o.role.id, name: o.role.name } : null,
        createdAt: o.createdAt,
      })),
    });
  } catch (e) {
    return handleError(e);
  }
}

const createSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8, '密码至少 8 位'),
  name: z.string().max(40).optional(),
  roleId: z.string().optional(),
});

export async function POST(req: Request) {
  try {
    const { operator } = await adminScope('operators.manage');
    const parsed = createSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0].message);
    const { password, name, roleId } = parsed.data;
    // 登录键小写(2026-08-29):存原样的话,`Admin@X.com` 与 `admin@x.com` 会各建一个账号,
    // 而两人都以为自己在管同一套权限。查重与建号必须用同一个键。
    const email = normalizeOperatorEmail(parsed.data.email);

    // New operators belong to the creator's own org (platform => tenantId null,
    // tenant admin => their tenant). No cross-org account creation here.
    const tenantId = operator.tenantId; // null for platform

    const dup = await prisma.operator.findUnique({ where: { email } });
    if (dup) return jsonError('该邮箱已是操作员', 409);

    // Role (if given) must be within the same org scope.
    if (roleId) {
      const role = await prisma.adminRole.findUnique({ where: { id: roleId } });
      if (!role) return jsonError('角色不存在', 404);
      if (role.tenantId !== tenantId) return jsonError('角色不在可管理范围', 400);
      // **指派角色也是授予权限**(2026-09-01 盘点 #3 · 实现时数同类查出的第三扇门)。
      // 只挡"建角色/改角色"是漏的:一个受限操作员可以**建一个新账号、挂上已存在的
      // 「运营管理员」角色**(全权限),密码由他自己设 —— 同一条提权路,换了扇门。
      // 判据与改角色完全一致,共用 `roleEditableBy`。
      const grant = roleEditableBy(role.permissions, operatorPermissions(operator), operator.tenantId === null);
      if (!grant.ok) {
        return jsonError(
          `该角色含你不具备的权限(${permissionSummary(grant.blocking)}),你不能把它指派给别人`,
          403,
        );
      }
    }

    const created = await prisma.operator.create({
      data: {
        tenantId,
        email,
        passwordHash: await hashPassword(password),
        // 密码是**创建者设的**,不是本人 → 首登强制改(与开户建租户管理员同一判据)
        mustChangePassword: true,
        name: name || email.split('@')[0],
        roleId: roleId || null,
        isSuper: false, // new operators are never platform-super
      },
    });
    await writeAudit({
      tenantId: operator.tenantId, actorLabel: operator.email,
      action: 'operator.create', targetType: 'operator', targetId: created.id, metadata: { email },
    });
    return jsonOk({ id: created.id });
  } catch (e) {
    return handleError(e);
  }
}
