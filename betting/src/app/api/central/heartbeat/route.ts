import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { authorizeInstance } from '@/lib/centralAuth';
import { handleHeartbeat } from '@/lib/centralLicense';
import { pemFromEnv } from '@/lib/license';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// Instance heartbeat (P3): liveness + version + license token. Center verifies the
// token and checks revocation; a bad status ALERTS on transition — the response is
// informational only, the instance never auto-restricts (soft-control decision).

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  instanceId: z.string().min(1).max(64),
  token: z.string().max(4096).nullish(),
  version: z.string().max(64).nullish(),
});

export async function POST(req: Request) {
  try {
    const parsed = bodySchema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    if (!authorizeInstance(req, parsed.data.instanceId)) return jsonError('未授权', 401);
    const publicKeyPem = pemFromEnv(process.env.CENTRAL_LICENSE_PUBLIC_KEY);
    if (!publicKeyPem) return jsonError('中心未配置 CENTRAL_LICENSE_PUBLIC_KEY', 503);
    const result = await handleHeartbeat(prisma, {
      instanceId: parsed.data.instanceId,
      token: parsed.data.token ?? null,
      version: parsed.data.version ?? null,
      publicKeyPem,
    });
    return jsonOk(result);
  } catch (e) {
    return handleError(e);
  }
}
