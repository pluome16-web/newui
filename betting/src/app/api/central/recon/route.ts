import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { centralAdminAuthorized } from '@/lib/centralAuth';
import { runRecon, probeDepositAddress } from '@/lib/centralRecon';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import type { DepositNetwork } from '@prisma/client';

// Central on-chain reconciliation tick (P2). Verifies reported money events against the
// chain (真伪) and optionally probes a deposit address window for under-reporting (漏报).
// Center-side RPC via RPC_URL_* env.

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  instanceId: z.string().min(1).max(64),
  limit: z.number().int().min(1).max(100).optional(),
  probe: z.object({
    network: z.string().max(32),
    address: z.string().max(128),
    fromBlock: z.number().int().min(0),
    toBlock: z.number().int().min(0),
  }).refine((p) => p.toBlock >= p.fromBlock && p.toBlock - p.fromBlock <= 200_000, '区块范围过大或非法').optional(),
});

export async function POST(req: Request) {
  try {
    if (!centralAdminAuthorized(req)) return jsonError('未授权', 401); // center-only; instances can't drive recon
    const parsed = bodySchema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const { instanceId, limit, probe } = parsed.data;

    const recon = await runRecon(prisma, instanceId, limit ?? 20);
    const probeResult = probe
      ? await probeDepositAddress(prisma, {
          instanceId,
          network: probe.network as DepositNetwork,
          address: probe.address,
          fromBlock: probe.fromBlock,
          toBlock: probe.toBlock,
        })
      : undefined;

    return jsonOk({ ...recon, probe: probeResult });
  } catch (e) {
    return handleError(e);
  }
}
