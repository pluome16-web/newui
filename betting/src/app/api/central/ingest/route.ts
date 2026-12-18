import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { authorizeInstance } from '@/lib/centralAuth';
import { ingestBatch, validateEvent } from '@/lib/centralIngest';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// Central ingestion endpoint (P1 minimal + P2 chain verification). Instances POST
// their outbox batches here. payloadText is stored via a ::jsonb cast, never
// JSON.parsed into JS numbers.

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  instanceId: z.string().min(1).max(64),
  events: z.array(z.object({
    seq: z.string(),
    table: z.string(),
    pk: z.string().max(128),
    op: z.string(),
    payloadText: z.string().max(65536), // DoS bound: per-event payload ≤ 64KB
    schemaVersion: z.number().int(),
    prevHash: z.string().max(128),
    hash: z.string().max(128),
  })).max(500),
});

export async function POST(req: Request) {
  try {
    const parsed = bodySchema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    if (!authorizeInstance(req, parsed.data.instanceId)) return jsonError('未授权', 401);
    for (const e of parsed.data.events) {
      const err = validateEvent(e);
      if (err) return jsonError(`事件校验失败(seq=${e.seq}):${err}`);
    }
    const result = await ingestBatch(prisma, parsed.data.instanceId, parsed.data.events);
    if (result.error) return jsonError(`哈希链校验失败:${result.error}`, 409); // alert 已记录
    return jsonOk(result);
  } catch (e) {
    return handleError(e);
  }
}
