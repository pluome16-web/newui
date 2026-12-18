import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';

const schema = z.object({
  title: z.string().min(1).max(120).optional(),
  body: z.string().min(1).max(4000).optional(),
  pinned: z.boolean().optional(),
  published: z.boolean().optional(),
});

// Update an announcement (toggle publish/pin, edit content). Tenant-scoped.
// 直接生效,不经审批闸(闸已于 2026-09-22 下线,PO 判断这类改动不需要人工复核)。
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('notifications.manage', { tenantOnly: true });
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const existing = await prisma.announcement.findUnique({ where: { id: params.id } });
    if (!existing || existing.tenantId !== operator.tenantId) return jsonError('公告不存在', 404);

    const data = parsed.data;
    if (Object.keys(data).length > 0) {
      await prisma.announcement.update({ where: { id: params.id }, data });
      const fields: string[] = [];
      if (data.title !== undefined) fields.push('标题');
      if (data.body !== undefined) fields.push('正文');
      if (data.published !== undefined) fields.push(data.published ? '发布' : '撤下');
      if (data.pinned !== undefined) fields.push(data.pinned ? '置顶' : '取消置顶');
      await writeAudit({
        tenantId: operator.tenantId, actorLabel: operator.email, action: 'announcement.update',
        targetType: 'announcement', targetId: params.id,
        metadata: { ...data, fields },
      });
    }
    return jsonOk({ id: params.id });
  } catch (e) {
    return handleError(e);
  }
}

// 删除属于收紧(公告从玩家那里消失),**不进闸** —— 把它押到批准之后,出事时撤不下来。
export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('notifications.manage', { tenantOnly: true });
    const existing = await prisma.announcement.findUnique({ where: { id: params.id } });
    if (!existing || existing.tenantId !== operator.tenantId) return jsonError('公告不存在', 404);
    await prisma.announcement.delete({ where: { id: params.id } });
    await writeAudit({ tenantId: operator.tenantId, actorLabel: operator.email, action: 'announcement.delete', targetType: 'announcement', targetId: params.id });
    return jsonOk({ id: params.id });
  } catch (e) {
    return handleError(e);
  }
}
