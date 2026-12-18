import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// List this tenant's announcements (published + drafts) for management.
export async function GET() {
  try {
    const { tenantFilter } = await adminScope('notifications.manage', { tenantOnly: true });
    const rows = await prisma.announcement.findMany({
      where: { ...tenantFilter },
      orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }],
      take: 100,
    });
    return jsonOk({ announcements: rows });
  } catch (e) {
    return handleError(e);
  }
}

const schema = z.object({
  title: z.string().min(1).max(120),
  body: z.string().min(1).max(4000),
  pinned: z.boolean().optional(),
  published: z.boolean().optional(),
});

// Publish a new announcement (visible to all of this tenant's players).
export async function POST(req: Request) {
  try {
    const { operator } = await adminScope('notifications.manage', { tenantOnly: true });
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');

    const a = await prisma.announcement.create({
      data: {
        tenantId: operator.tenantId!,
        title: parsed.data.title,
        body: parsed.data.body,
        pinned: parsed.data.pinned ?? false,
        published: parsed.data.published ?? true,
        createdBy: operator.email,
      },
    });
    await writeAudit({ tenantId: operator.tenantId, actorLabel: operator.email, action: 'announcement.create', targetType: 'announcement', targetId: a.id });
    return jsonOk({ id: a.id });
  } catch (e) {
    return handleError(e);
  }
}
