import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { centralAdminAuthorized } from '@/lib/centralAuth';
import { issueLicense, revokeLicense } from '@/lib/centralLicense';
import { pemFromEnv } from '@/lib/license';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// Central license lifecycle (P3): issue (Ed25519-signed, offline-verifiable) / revoke.
// Revocation only ALERTS via heartbeat — never auto-restricts (soft-control decision).

export const dynamic = 'force-dynamic';

const bodySchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('issue'),
    instanceId: z.string().min(1).max(64),
    tenantSlug: z.string().min(1).max(64),
    plan: z.string().max(32).optional(),
    days: z.number().int().min(1).max(3650),
  }),
  z.object({
    action: z.literal('revoke'),
    instanceId: z.string().min(1).max(64),
  }),
]);

export async function POST(req: Request) {
  try {
    if (!centralAdminAuthorized(req)) return jsonError('未授权', 401); // center-only secret; instances can't self-mint/revoke
    const parsed = bodySchema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');

    if (parsed.data.action === 'issue') {
      const privateKeyPem = pemFromEnv(process.env.CENTRAL_LICENSE_PRIVATE_KEY);
      if (!privateKeyPem) return jsonError('中心未配置 CENTRAL_LICENSE_PRIVATE_KEY', 503);
      const { instanceId, tenantSlug, plan, days } = parsed.data;
      const result = await issueLicense(prisma, { instanceId, tenantSlug, plan, days, privateKeyPem });
      return jsonOk(result);
    }
    const revoked = await revokeLicense(prisma, parsed.data.instanceId);
    return jsonOk({ revoked });
  } catch (e) {
    return handleError(e);
  }
}
