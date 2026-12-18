import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { authorizeInstance } from '@/lib/centralAuth';
import { ingestSnapshot } from '@/lib/centralIngest';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// Central snapshot ingestion (P1 补全): receives baseline table rows from an instance
// that had data before connecting. Payload rows arrive as raw jsonb TEXT (precision rule).

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  instanceId: z.string().min(1).max(64),
  table: z.string().min(1).max(64),
  rows: z.array(z.object({
    pk: z.string().min(1).max(128),
    rowText: z.string().max(65536), // DoS bound: per-row payload ≤ 64KB
  })).max(1000),
});

export async function POST(req: Request) {
  try {
    const parsed = bodySchema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    if (!authorizeInstance(req, parsed.data.instanceId)) return jsonError('未授权', 401);
    const result = await ingestSnapshot(prisma, parsed.data.instanceId, parsed.data.table, parsed.data.rows);
    return jsonOk(result);
  } catch (e) {
    return handleError(e);
  }
}
