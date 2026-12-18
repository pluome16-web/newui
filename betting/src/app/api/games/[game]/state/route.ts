import { requireUser } from '@/lib/auth';
import { getOrCreateSeedState } from '@/games/seed';
import { getGameDef } from '@/games/registry';
import { prisma } from '@/lib/prisma';
import { fromMinorUnits } from '@/lib/money';
import { jsonOk, jsonError, handleError } from '@/lib/api';

export async function GET(_req: Request, { params }: { params: { game: string } }) {
  try {
    const def = getGameDef(params.game);
    if (!def) return jsonError('未知游戏', 404);

    const user = await requireUser();
    const seed = await getOrCreateSeedState(user.id);

    const rounds = await prisma.gameRound.findMany({
      // tenantId is redundant with the session-derived userId (a user lives in
      // one tenant) but kept explicit so the tenant boundary is enforced at the
      // query, not just implied by the FK.
      where: { tenantId: user.tenantId, userId: user.id, game: def.code },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });

    const history = rounds.map((r) => {
      const rotated = r.serverSeedHash !== seed.serverSeedHash;
      return {
        id: r.id,
        nonce: r.nonce,
        currency: r.currency,
        betAmount: fromMinorUnits(r.betAmount, r.currency),
        payoutAmount: fromMinorUnits(r.payoutAmount, r.currency),
        params: r.params,
        result: r.result,
        clientSeed: r.clientSeed,
        serverSeedHash: r.serverSeedHash,
        serverSeed: rotated ? r.serverSeed : null, // revealed only after rotation
        createdAt: r.createdAt,
      };
    });

    return jsonOk({
      game: { code: def.code, name: def.name, emoji: def.emoji },
      seed: { serverSeedHash: seed.serverSeedHash, clientSeed: seed.clientSeed, nonce: seed.nonce },
      history,
    });
  } catch (e) {
    return handleError(e);
  }
}
