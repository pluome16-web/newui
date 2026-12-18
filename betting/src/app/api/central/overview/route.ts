import { prisma } from '@/lib/prisma';
import { centralAdminAuthorized } from '@/lib/centralAuth';
import { centerOverview } from '@/lib/centralLicense';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// Center overview (P3, the seed of 平台功能迁移): per-instance liveness, license state,
// event counts, recon mismatches, alert tallies — aggregated from reported data only.
// Fleet-wide → center-admin only (instances must not enumerate the whole fleet).

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    if (!centralAdminAuthorized(req)) return jsonError('未授权', 401);
    return jsonOk(await centerOverview(prisma));
  } catch (e) {
    return handleError(e);
  }
}
