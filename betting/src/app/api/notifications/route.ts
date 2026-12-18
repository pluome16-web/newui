import { requireUser } from '@/lib/auth';
import { listForUser, markRead } from '@/lib/notifications';
import { jsonOk, handleError } from '@/lib/api';

// Player inbox (站内信): tenant broadcasts + messages addressed to me.
export async function GET() {
  try {
    const user = await requireUser();
    const { items, unread } = await listForUser(user.tenantId, user.id);
    return jsonOk({ unread, items });
  } catch (e) {
    return handleError(e);
  }
}

// Mark notifications read: { ids: string[] } or { all: true }.
export async function POST(req: Request) {
  try {
    const user = await requireUser();
    const body = (await req.json().catch(() => ({}))) as { ids?: string[]; all?: boolean };
    let ids = Array.isArray(body.ids) ? body.ids : [];
    if (body.all) {
      const { items } = await listForUser(user.tenantId, user.id);
      ids = items.filter((i) => !i.read).map((i) => i.id);
    }
    await markRead(user.id, ids);
    const { unread } = await listForUser(user.tenantId, user.id);
    return jsonOk({ unread });
  } catch (e) {
    return handleError(e);
  }
}
