import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { jsonOk, handleError } from '@/lib/api';

// 本租户已用过的标签(打标签输入的联想来源)。不建词表页 —— 联想足够防手误,
// 词表管理是又一个配置面(PRD 拍板:轻方案)。
export async function GET() {
  try {
    // tenantOnly:true → 平台管理员已被拒,operator.tenantId 必有值(不必再绕 tenantFilter 断言)。
    const { operator } = await adminScope('users.view', { tenantOnly: true });
    const rows = await prisma.$queryRaw<Array<{ tag: string; n: number }>>`
      SELECT unnest(tags) AS tag, COUNT(*)::int AS n FROM "User"
      WHERE "tenantId" = ${operator.tenantId!}
      GROUP BY 1 ORDER BY n DESC LIMIT 100`;
    return jsonOk({ tags: rows.map((r) => r.tag) });
  } catch (e) {
    return handleError(e);
  }
}
