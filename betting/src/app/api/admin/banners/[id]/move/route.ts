import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { jsonOk, jsonError, handleError } from '@/lib/api';

const schema = z.object({ dir: z.enum(['up', 'down']) });

// 调整 Banner 顺序:与相邻条目交换 sortOrder(事务内),到顶/到底为无操作。
export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('marketing.manage', { tenantOnly: true });
    const tenantId = operator.tenantId!;
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');

    const current = await prisma.banner.findFirst({ where: { id: params.id, tenantId } });
    if (!current) return jsonError('Banner 不存在', 404);

    const neighbor = await prisma.banner.findFirst({
      where: {
        tenantId,
        sortOrder: parsed.data.dir === 'up' ? { lt: current.sortOrder } : { gt: current.sortOrder },
      },
      orderBy: { sortOrder: parsed.data.dir === 'up' ? 'desc' : 'asc' },
    });
    if (!neighbor) return jsonOk({ moved: false });

    await prisma.$transaction([
      prisma.banner.update({ where: { id: current.id }, data: { sortOrder: neighbor.sortOrder } }),
      prisma.banner.update({ where: { id: neighbor.id }, data: { sortOrder: current.sortOrder } }),
    ]);
    return jsonOk({ moved: true });
  } catch (e) {
    return handleError(e);
  }
}
