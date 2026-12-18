import { requireTenant, tenantBigWinMultiplier } from '@/lib/tenant';
import { prisma } from '@/lib/prisma';
import { fromMinorUnits } from '@/lib/money';
import { getGameDef } from '@/games/registry';
import { jsonOk, handleError } from '@/lib/api';
import type { Prisma } from '@prisma/client';

function mask(name: string): string {
  if (name.length <= 2) return name[0] + '*';
  return name.slice(0, 2) + '***';
}

// Live bets feed across the tenant (most recent settled rounds).
// ?big=1 → 服务端按租户配置的大奖阈值(config.bigWinMultiplier,默认 ×50)过滤:
// payoutAmount >= betAmount × 阈值,纯 BigInt 列比较(不解析 result JSON),
// 扫描窗口放宽到最近 500 局,保证低频大奖也能被捞到。
export async function GET(req: Request) {
  try {
    const tenant = await requireTenant();
    const bigMultiplier = tenantBigWinMultiplier(tenant);
    const big = new URL(req.url).searchParams.get('big') === '1';

    const where: Prisma.GameRoundWhereInput = { tenantId: tenant.id };
    let rounds = await prisma.gameRound.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: big ? 500 : 25,
      include: { user: { select: { displayName: true, username: true } } },
    });
    if (big) {
      const mult = BigInt(bigMultiplier);
      rounds = rounds.filter((r) => r.betAmount > 0n && r.payoutAmount >= r.betAmount * mult).slice(0, 25);
    }

    return jsonOk({
      bigMultiplier,
      feed: rounds.map((r) => {
        const result = r.result as Record<string, unknown>;
        return {
          id: r.id,
          game: getGameDef(r.game)?.name ?? r.game,
          gameCode: r.game,
          player: mask(r.user.displayName || r.user.username),
          currency: r.currency,
          bet: fromMinorUnits(r.betAmount, r.currency),
          payout: fromMinorUnits(r.payoutAmount, r.currency),
          multiplier: typeof result.multiplier === 'number' ? result.multiplier : 0,
          win: r.payoutAmount > r.betAmount,
          createdAt: r.createdAt,
        };
      }),
    });
  } catch (e) {
    return handleError(e);
  }
}
