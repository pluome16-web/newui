import { adminScope } from '@/lib/adminScope';
import { tenantById } from '@/lib/tenant';
import { prisma } from '@/lib/prisma';
import { memberFundsByUser } from '@/lib/adminMemberFunds';
import { parseMemberIds } from '@/lib/memberFundsSpec';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 用户列表的资金列(PRD 2026-10-04-user-list-funds §3.2):一次取回当前页所有会员的「历史累计 + 今日」。只读。
// 口径与用户详情的资金汇总是同一个函数(`memberFundsColumns`)。
// 传进来的 id 先按会话里的租户收窄 —— 别家的 id 当作不存在:不报错、也不回数。
export async function GET(req: Request) {
  try {
    const { operator } = await adminScope('users.view', { tenantOnly: true });
    const tenant = operator.tenantId ? await tenantById(operator.tenantId) : null;
    if (!tenant) return jsonError('租户不存在', 404);
    const parsed = parseMemberIds(new URL(req.url).searchParams.get('ids'));
    if (!parsed.ok) return jsonError(parsed.error, 400);
    const members = await prisma.user.findMany({
      where: { tenantId: tenant.id, id: { in: parsed.ids } },
      // 不写 take:`id in` 本身就把结果限在传进来的这几个(上限 100,`parseMemberIds` 已拦)。
      select: { id: true },
    });
    return jsonOk(await memberFundsByUser(tenant, members.map((m) => m.id)));
  } catch (e) {
    return handleError(e);
  }
}
