import { requireUser } from '@/lib/auth';
import { listPublishedAnnouncements } from '@/lib/notifications';
import { jsonOk, handleError } from '@/lib/api';

// Published announcements (公告) for the player's tenant — all users see these.
export async function GET() {
  try {
    const user = await requireUser();
    const rows = await listPublishedAnnouncements(user.tenantId);
    return jsonOk({
      announcements: rows.map((a) => ({ id: a.id, title: a.title, body: a.body, pinned: a.pinned, createdAt: a.createdAt })),
    });
  } catch (e) {
    return handleError(e);
  }
}
