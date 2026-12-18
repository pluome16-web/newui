import { z } from 'zod';
import { requireUser } from '@/lib/auth';
import { tenantById } from '@/lib/tenant';
import { playGame, GameError } from '@/games/engine';
import { getGameDef } from '@/games/registry';
import { isGameAvailable } from '@/lib/games';
import { toMinorUnits, fromMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { evaluateBetRisk, evaluateBigWin } from '@/lib/risk';
import { noteRiskEvalFailure } from '@/lib/riskEvalSignal';
import { materializeVipLevel } from '@/lib/vipXp';

/** 直调让位标记:借用既有 try/catch 的忽略语义跳过,不新增分支缩进。 */
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { ipRateLimit } from '@/lib/rateLimit';

const schema = z.object({
  amount: z.string().min(1),
  params: z.record(z.any()).default({}),
});

export async function POST(req: Request, { params }: { params: { game: string } }) {
  try {
    const rl = await ipRateLimit(req, `play`, 300, 1 * 60 * 1000);
    if (!rl.ok) return jsonError('操作过于频繁,请稍后再试', 429);
    const def = getGameDef(params.game);
    if (!def) return jsonError('未知游戏', 404);

    const user = await requireUser();
    // The player's own tenant is authoritative (never the request Host).
    const tenant = await tenantById(user.tenantId);
    if (!tenant) return jsonError('租户不存在', 404);
    // The game must be published + allowed for this tenant.
    if (!(await isGameAvailable(tenant.id, def.code))) return jsonError('该游戏未上架', 403);
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const { amount, params: gameParams } = parsed.data;

    // All gameplay is in USD (the standard currency).
    const currency = ACCOUNT_CURRENCY;
    let minor: bigint;
    try {
      minor = toMinorUnits(amount, currency);
    } catch {
      return jsonError('金额格式不正确');
    }

    const { round, outcome, payout, balanceAfter, roundNo } = await playGame({
      gameCode: def.code,
      userId: user.id,
      tenantId: tenant.id,
      currency,
      betAmount: minor,
      params: gameParams,
      tenant, // 引擎按「每游戏 × 分组 × 默认」三层算 VIP 经验(VIP 关则 0)
    });

    // Risk evaluation must never break gameplay —— 但出错要被数到(T07):服务状况页「风控判定」据此亮黄。
    try {
      await evaluateBetRisk({ tenant, userId: user.id, currency, betAmount: minor });
    } catch (e) {
      await noteRiskEvalFailure('bet', tenant.id, e);
    }
    try {
      await evaluateBigWin({ tenant, userId: user.id, currency, payoutAmount: round.payoutAmount, source: def.code });
    } catch (e) {
      await noteRiskEvalFailure('big_win', tenant.id, e);
    }
    // 推广返佣**不在这里直调**(2026-07-25 L2 双轨退役):它由 `referral-commission`
    // 订阅者从下注事务内 emit 的 `bet.settled` 驱动。差别不只是"换个地方调" ——
    // 直调是 post-commit + `catch {}`,失败即**静默丢弃**;走事件总线才有至少一次投递、
    // 失败重试与 failed 计数。锚是同一个 roundId,两条路径本就等价。
    // VIP 等级物化:XP 已在下注事务内累加,post-commit 检测跨门槛并升级(不阻断游戏)。
    try {
      await materializeVipLevel(tenant, user.id);
    } catch {
      /* ignore */
    }
    // 实时打码返水同理,由 `rebate-accrual` 订阅者接同一条 `bet.settled`,锚 `round:{roundId}` 不变。
    // bet.settled 已挪进 playGame 的下注事务(#163,engine.ts)—— 与钱/局/打码原子,
    // 此处不再 post-commit 补发,否则同局双事件。

    return jsonOk({
      roundId: round.id,
      // 注单号:存的是 16 位纯数字,**接口不拼分隔符** —— 展示形态由前端 `formatRoundNo` 负责(T07)。
      roundNo,
      nonce: round.nonce,
      win: outcome.win,
      multiplier: outcome.multiplier,
      result: round.result,
      payout: fromMinorUnits(payout, currency),
      balanceAfter: fromMinorUnits(balanceAfter, currency),
      serverSeedHash: round.serverSeedHash,
      clientSeed: round.clientSeed,
    });
  } catch (e) {
    if (e instanceof GameError) return jsonError(e.message, 400);
    return handleError(e);
  }
}
