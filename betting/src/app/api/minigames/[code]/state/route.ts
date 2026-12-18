import { requireUser } from '@/lib/auth';
import { tenantById } from '@/lib/tenant';
import { getOrCreateSeedState } from '@/games/seed';
import { prisma } from '@/lib/prisma';
import { getUserBalance } from '@/lib/ledger';
import { fromMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { isMinigameCode, minigameEnabled, minigameMeta } from '@/lib/minigameConfig';
import { minigameConfigView, roundView } from '@/lib/minigameView';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 营销小游戏的玩家状态:开关、奖金表、种子承诺、余额、最近 20 局。
// 关着也照常返回(历史与验证不受开关影响),由前端据 `enabled` 显示兜底。
export async function GET(_req: Request, { params }: { params: { code: string } }) {
  try {
    if (!isMinigameCode(params.code)) return jsonError('未知游戏', 404);
    const user = await requireUser();
    const tenant = await tenantById(user.tenantId);
    if (!tenant) return jsonError('租户不存在', 404);

    const seed = await getOrCreateSeedState(user.id);
    const [rounds, balance] = await Promise.all([
      prisma.miniGameRound.findMany({
        where: { tenantId: user.tenantId, userId: user.id, game: params.code },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
      getUserBalance(user.id, user.tenantId, ACCOUNT_CURRENCY),
    ]);
    const nos = rounds.length
      ? await prisma.roundNo.findMany({
          where: { tenantId: user.tenantId, source: 'MINIGAME', anchorKey: { in: rounds.map((r) => r.id) } },
          select: { no: true, anchorKey: true },
        })
      : [];
    const noOf = new Map(nos.map((n) => [n.anchorKey, n.no]));

    const meta = minigameMeta(params.code);
    return jsonOk({
      game: { code: params.code, name: meta?.name ?? params.code },
      enabled: minigameEnabled(tenant.config, params.code),
      config: minigameConfigView(params.code),
      seed: { serverSeedHash: seed.serverSeedHash, clientSeed: seed.clientSeed, nonce: seed.nonce },
      balance: fromMinorUnits(balance, ACCOUNT_CURRENCY),
      history: rounds.map((r) => roundView(r, seed.serverSeedHash, noOf.get(r.id) ?? null)),
    });
  } catch (e) {
    return handleError(e);
  }
}
