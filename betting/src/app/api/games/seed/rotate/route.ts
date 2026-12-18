import { z } from 'zod';
import { requireUser } from '@/lib/auth';
import { rotateSeed } from '@/games/seed';
import { jsonOk, jsonError, handleError } from '@/lib/api';

const schema = z.object({ clientSeed: z.string().max(64).optional() });

export async function POST(req: Request) {
  try {
    const user = await requireUser();
    const body = await req.json().catch(() => ({}));
    const parsed = schema.safeParse(body);
    if (!parsed.success) return jsonError('参数错误');
    const result = await rotateSeed(user.id, parsed.data.clientSeed);
    return jsonOk(result);
  } catch (e) {
    return handleError(e);
  }
}
