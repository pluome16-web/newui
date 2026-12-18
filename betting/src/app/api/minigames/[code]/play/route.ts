import { z } from 'zod';
import { requireUser } from '@/lib/auth';
import { tenantById } from '@/lib/tenant';
import { playMinigame, MinigameError } from '@/games/minigames/engine';
import { isMinigameCode } from '@/lib/minigameConfig';
import { LUCKYWHEEL_CODE } from '@/games/minigames/luckywheel';
import { toMinorUnits, fromMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { evaluateBetRisk, evaluateBigWin } from '@/lib/risk';
import { noteRiskEvalFailure } from '@/lib/riskEvalSignal';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { ipRateLimit } from '@/lib/rateLimit';

// 营销小游戏下注(PRD `2026-09-19-minigames-wheel-chohan` §3.2)。
// 转盘:`{ params: { tier, times } }`,注额由档位 × 次数算出,不收客户端金额。
// 猜单双:`{ params: { side }, amount }`,金额只收五档筹码(引擎里校验)。
const schema = z.object({
  params: z.record(z.unknown()).default({}),
  amount: z.string().optional(),
});

export async function POST(req: Request, { params }: { params: { code: string } }) {
  try {
    const rl = await ipRateLimit(req, 'play', 300, 60 * 1000);
    if (!rl.ok) return jsonError('操作过于频繁,请稍后再试', 429);
    if (!isMinigameCode(params.code)) return jsonError('未知游戏', 404);

    const user = await requireUser();
    // 租户只信会话,不信 Host / 传参。
    const tenant = await tenantById(user.tenantId);
    if (!tenant) return jsonError('租户不存在', 404);

    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) return jsonError('参数错误');

    let input;
    if (params.code === LUCKYWHEEL_CODE) {
      input = { game: LUCKYWHEEL_CODE, params: parsed.data.params } as const;
    } else {
      let stakeCents: bigint;
      try {
        stakeCents = toMinorUnits(parsed.data.amount ?? '', ACCOUNT_CURRENCY);
      } catch {
        return jsonError('金额格式不正确');
      }
      input = { game: 'chohan', params: parsed.data.params, stakeCents } as const;
    }

    const out = await playMinigame({ tenant, userId: user.id, input });

    // 风控两项(PRD §3.9 ②):大额下注按整次总额;单笔大奖按净赢(派彩 − 注额),没赢钱不报。
    // 风控出错不许打断游戏,但要被数到(服务状况页「风控判定」据此亮黄)。
    try {
      await evaluateBetRisk({ tenant, userId: user.id, currency: ACCOUNT_CURRENCY, betAmount: out.stakeCents });
    } catch (e) {
      await noteRiskEvalFailure('bet', tenant.id, e);
    }
    const netWin = out.payoutCents - out.stakeCents;
    if (netWin > 0n) {
      try {
        await evaluateBigWin({ tenant, userId: user.id, currency: ACCOUNT_CURRENCY, payoutAmount: netWin, source: params.code });
      } catch (e) {
        await noteRiskEvalFailure('big_win', tenant.id, e);
      }
    }

    return jsonOk({
      roundId: out.round.id,
      roundNo: out.roundNo,
      nonce: out.round.nonce,
      result: out.result,
      stake: fromMinorUnits(out.stakeCents, ACCOUNT_CURRENCY),
      payout: fromMinorUnits(out.payoutCents, ACCOUNT_CURRENCY),
      balanceAfter: fromMinorUnits(out.balanceAfter, ACCOUNT_CURRENCY),
      serverSeedHash: out.round.serverSeedHash,
      clientSeed: out.round.clientSeed,
    });
  } catch (e) {
    if (e instanceof MinigameError) return jsonError(e.message, 400);
    return handleError(e);
  }
}
