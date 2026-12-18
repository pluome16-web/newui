import 'server-only';
import { DomainError } from '@/lib/domainError';
import { prisma } from '@/lib/prisma';
import { getOrCreateAccount, postJournal, InsufficientFundsError } from '@/lib/ledger';
import { assertUserActive, BetGateError } from '@/lib/betGate';
import { fundsHoldOf, FUNDS_HOLD_PLAYER_MESSAGE } from '@/lib/fundsHold';
import { loadGameLimits, overBetLimit } from '@/lib/gameLimits';
import { tenantSuspendedFresh } from '@/lib/tenant';
import { withTxRetry } from '@/lib/txRetry';
import { fromMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { ensureRoundNo, RoundNoExhaustedError } from '@/lib/roundNo';
import { reportTzOf } from '@/lib/reportTz';
import { floatStream } from '@/lib/provablyFair';
import { minigameEnabled, MINIGAME_DISABLED_MSG } from '@/lib/minigameConfig';
import type { Prisma, Tenant } from '@prisma/client';
import { getOrCreateSeedState } from '../seed';
import {
  LUCKYWHEEL_CODE, WHEEL_PAYTABLE_VERSION, wheelParamsSchema, wheelStakeCents, wheelMaxPayoutCents, drawWheel,
  wheelStoredParamsSchema, wheelResultSchema,
} from './luckywheel';
import {
  CHOHAN_CODE, CHOHAN_PAYTABLE_VERSION, chohanParamsSchema, isChohanStake, chohanMaxPayoutCents, rollChohan,
  chohanStoredParamsSchema, chohanResultSchema,
} from './chohan';

// 营销小游戏的下注引擎(PRD `docs/prd/2026-09-19-minigames-wheel-chohan.md` §3.1–3.2)。
//
// ── 为什么不复用 `playGame`(src/games/engine.ts)────────────────────────────
// `playGame` 每一注都会写 `GameRound`、推进打码、累加 VIP 经验、发 `bet.settled`;而 PO 定小游戏
// 下注「全都不计」营销。打码 / 返水 / 返佣 / VIP 礼金 / 亏损返现 / 活动提现门槛 / 营销补漏
// 都直接扫 `GameRound` 或 `bet.settled` 且不按游戏过滤 —— 所以这里写独立的 `MiniGameRound`,
// **一律不调** `recordWagering` / `vipXp` / `wageredPoints` / `AnalyticsEvents.betSettled`。
//
// ── 与 `playGame` 共用、必须保持一致的部分 ─────────────────────────────────
// 下注闸(租户停用 · 单笔上限 · 账户状态 · 资金保护态)、玩家种子与行锁、账本形状、注单号、异常映射。
// 闸的集合由 `test/minigameEngine.test.ts` 钉着与 `playGame` 相等 —— 给那边加闸而这里没跟上会红。

export class MinigameError extends DomainError {}

export type MinigamePlayInput =
  | { game: typeof LUCKYWHEEL_CODE; params: unknown }
  | { game: typeof CHOHAN_CODE; params: unknown; stakeCents: bigint };

export interface MinigamePlayArgs {
  tenant: Tenant;
  userId: string;
  input: MinigamePlayInput;
}

interface Planned {
  game: string;
  stakeCents: bigint;
  maxPayoutCents: bigint;
  storedParams: Prisma.InputJsonObject;
  /** 出结果:给定种子三元组 → 结果与派彩(纯函数)。 */
  settle: (serverSeed: string, clientSeed: string, nonce: number) => { result: Prisma.InputJsonObject; payoutCents: bigint };
}

/** 参数校验 + 算出注额与最坏派彩。只做纯计算,任何不合法都在这里拒绝。 */
function plan(input: MinigamePlayInput): Planned {
  if (input.game === LUCKYWHEEL_CODE) {
    const parsed = wheelParamsSchema.safeParse(input.params);
    if (!parsed.success) throw new MinigameError('请选择转盘档位与抽奖次数');
    const p = parsed.data;
    const version = WHEEL_PAYTABLE_VERSION;
    return {
      game: LUCKYWHEEL_CODE,
      stakeCents: wheelStakeCents(p, version),
      maxPayoutCents: wheelMaxPayoutCents(p, version),
      storedParams: wheelStoredParamsSchema.parse({ ...p, paytableVersion: version }),
      settle: (s, c, n) => {
        const { result, payoutCents } = drawWheel(floatStream(s, c, n, p.times), p, version);
        return { result: wheelResultSchema.parse(result), payoutCents };
      },
    };
  }
  const parsed = chohanParamsSchema.safeParse(input.params);
  if (!parsed.success) throw new MinigameError('请选择押单或押双');
  const version = CHOHAN_PAYTABLE_VERSION;
  if (!isChohanStake(input.stakeCents, version)) throw new MinigameError('请选择筹码 $1 / $5 / $10 / $20 / $50');
  const p = parsed.data;
  const stake = input.stakeCents;
  return {
    game: CHOHAN_CODE,
    stakeCents: stake,
    maxPayoutCents: chohanMaxPayoutCents(stake, version),
    storedParams: chohanStoredParamsSchema.parse({ ...p, paytableVersion: version }),
    settle: (s, c, n) => {
      const { result, payoutCents } = rollChohan(floatStream(s, c, n, 2), p, stake, version);
      return { result: chohanResultSchema.parse(result), payoutCents };
    },
  };
}

export async function playMinigame(args: MinigamePlayArgs) {
  const { tenant, userId } = args;
  const currency = ACCOUNT_CURRENCY; // 奖金表只按美元定,币种不从请求取
  const p = plan(args.input);

  if (!minigameEnabled(tenant.config, p.game)) throw new MinigameError(MINIGAME_DISABLED_MSG);
  // 以下三道与 `playGame` 同一套(闸对齐守卫钉着)。
  if (await tenantSuspendedFresh(tenant.id)) throw new MinigameError('本站已停止运营,余额可正常提现');
  const limits = await loadGameLimits(tenant.id);
  if (overBetLimit(p.stakeCents, limits.maxBetCents)) {
    throw new MinigameError(`单笔投注不超过 $${fromMinorUnits(limits.maxBetCents, ACCOUNT_CURRENCY)}`);
  }
  // 最高派彩预检用整数的「最坏派彩」,不走倍数乘法(PRD §3.2 ①)。
  if (limits.maxPayoutCents > 0n && p.maxPayoutCents > limits.maxPayoutCents) {
    throw new MinigameError(`单笔最高派彩不超过 $${fromMinorUnits(limits.maxPayoutCents, ACCOUNT_CURRENCY)}(请降低档位或次数)`);
  }

  // 先建种子行,下面的 FOR UPDATE 才锁得到(新玩家第一局)。
  await getOrCreateSeedState(userId);
  const tzOffsetMin = await reportTzOf(tenant.id);

  try {
    return await withTxRetry(() => prisma.$transaction(async (tx) => {
      // 与自研游戏共用同一把行锁:同一玩家的所有下注与种子轮换串行,nonce 不会被读成同一个。
      await tx.$queryRaw`SELECT id FROM "SeedState" WHERE "userId" = ${userId} FOR UPDATE`;
      await assertUserActive(tx, userId);
      // 资金保护态:与 `playGame` 同一道闸、同一句玩家原文(2026-09-19 master 已给自研与六合彩加上;闸对齐守卫要求两边一致)。
      if (await fundsHoldOf(tx, userId)) throw new BetGateError(FUNDS_HOLD_PLAYER_MESSAGE);

      const seed = await tx.seedState.findUnique({ where: { userId } });
      if (!seed) throw new MinigameError('种子状态缺失');
      const nonce = seed.nonce + 1;

      const userAcc = await getOrCreateAccount(tx, { tenantId: tenant.id, type: 'USER', currency, userId });
      const houseAcc = await getOrCreateAccount(tx, { tenantId: tenant.id, type: 'HOUSE', currency });

      const { result, payoutCents } = p.settle(seed.serverSeed, seed.clientSeed, nonce);

      // 先建局 → 再发号 → 再记账(与 `playGame` 同序:号的锚是局 id,账的 reference 是号)。
      const round = await tx.miniGameRound.create({
        data: {
          tenantId: tenant.id, userId, game: p.game, currency,
          betAmount: p.stakeCents, payoutAmount: payoutCents,
          serverSeed: seed.serverSeed, serverSeedHash: seed.serverSeedHash, clientSeed: seed.clientSeed, nonce,
          params: p.storedParams, result,
        },
      });
      const roundNo = await ensureRoundNo(tx, {
        tenantId: tenant.id, source: 'MINIGAME', anchorKey: round.id, userId, at: round.createdAt, tzOffsetMin,
      });

      // metadata:`game` 不带冒号 + 数字 `nonce` → 钱包流水把 reference 认作注单号(`walletRoundNo`);
      // `minigame: true` → 画像 / 评级 / 玩家价值报表据此把小游戏排除出价值侧(PRD §3.9 ①)。
      const metadata = { game: p.game, nonce, minigame: true };
      await postJournal(tx, {
        tenantId: tenant.id, type: 'BET', reference: roundNo,
        // 带种子承诺哈希:轮换种子会把 nonce 清零,只用 nonce 编键会在轮换后撞车(src/games/CLAUDE.md)。
        idempotencyKey: `minigame-bet:${p.game}:${seed.serverSeedHash}:${nonce}`,
        metadata,
        postings: [
          { account: userAcc, amount: -p.stakeCents },
          { account: houseAcc, amount: p.stakeCents },
        ],
      });
      if (payoutCents > 0n) {
        await postJournal(tx, {
          tenantId: tenant.id, type: 'PAYOUT', reference: roundNo,
          idempotencyKey: `minigame-payout:${p.game}:${seed.serverSeedHash}:${nonce}`,
          metadata,
          postings: [
            { account: houseAcc, amount: -payoutCents },
            { account: userAcc, amount: payoutCents },
          ],
        });
      }

      await tx.seedState.update({ where: { userId }, data: { nonce } });

      const balanceAfter = await tx.account.findUnique({ where: { id: userAcc.id } });
      return { round, roundNo, result, stakeCents: p.stakeCents, payoutCents, balanceAfter: balanceAfter?.balance ?? 0n };
    }));
  } catch (e) {
    if (e instanceof InsufficientFundsError) throw new MinigameError('余额不足');
    if (e instanceof BetGateError) throw new MinigameError(e.message);
    if (e instanceof RoundNoExhaustedError) throw new MinigameError('下注失败,请重试');
    throw e;
  }
}
