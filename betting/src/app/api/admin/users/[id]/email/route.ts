import { adminScope } from '@/lib/adminScope';
import { prisma } from '@/lib/prisma';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 「查看会员完整邮箱」(PRD 2026-10-03-member-funds-and-ledger §3.1 / §6)。
//
// 列表接口只下发打码值;明文只经这里一次一人地取。**先落审计、再返回明文** ——
// 审计写不进去就不给(这里不用 `writeAuditBestEffort`):查看个人数据唯一的追责依据就是这一行,
// 「给了但没留痕」比「这次没看成」更糟。POST 而不是 GET:不让明文进浏览器历史与中间层缓存。
export async function POST(_req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('users.view', { tenantOnly: true });
    if (!operator.tenantId) return jsonError('租户不存在', 404);
    const user = await prisma.user.findFirst({
      where: { id: params.id, tenantId: operator.tenantId },
      select: { id: true, username: true, email: true },
    });
    if (!user) return jsonError('用户不存在', 404);
    if (!user.email) return jsonOk({ email: null });
    await writeAudit({
      tenantId: operator.tenantId,
      actorLabel: operator.email,
      action: 'user.revealEmail',
      targetType: 'user',
      targetId: user.id,
      metadata: { username: user.username },
    });
    return jsonOk({ email: user.email });
  } catch (e) {
    return handleError(e);
  }
}
