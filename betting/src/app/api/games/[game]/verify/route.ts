import { z } from 'zod';
import { hashServerSeed } from '@/lib/provablyFair';
import { getGameDef } from '@/games/registry';
import { jsonOk, jsonError } from '@/lib/api';

// Public verifier: recompute any game's outcome from the revealed seed.
const schema = z.object({
  serverSeed: z.string().min(1),
  clientSeed: z.string().min(1),
  nonce: z.number().int().nonnegative(),
  params: z.record(z.any()).default({}),
});

export async function POST(req: Request, { params }: { params: { game: string } }) {
  const def = getGameDef(params.game);
  if (!def) return jsonError('未知游戏', 404);

  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return jsonError('参数错误');
  const { serverSeed, clientSeed, nonce, params: gameParams } = parsed.data;

  const outcome = def.play({ serverSeed, clientSeed, nonce, params: gameParams, houseEdgeBps: def.edgeBps });
  return jsonOk({ serverSeedHash: hashServerSeed(serverSeed), outcome });
}
