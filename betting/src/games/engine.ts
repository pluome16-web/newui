import 'server-only';
import { DomainError } from '@/lib/domainError';
import { prisma } from '@/lib/prisma';
import { getOrCreateAccount, postJournal, InsufficientFundsError } from '@/lib/ledger';
import { assertBetResult } from '@/lib/betResultSchemas';
import { recordWagering } from '@/lib/bonus';
import { venueOfGame } from '@/lib/venues';
import { liveWagerConfig } from '@/lib/gamePlane';
import { AnalyticsEvents } from '@/lib/analyticsEvents';
import { vipXpDelta } from '@/lib/vipXp';
import { assertUserActive, BetGateError } from '@/lib/betGate';
import { fundsHoldOf, FUNDS_HOLD_PLAYER_MESSAGE } from '@/lib/fundsHold';
import { loadGameLimits, overBetLimit } from '@/lib/gameLimits';
import { tenantSuspendedFresh } from '@/lib/tenant';
import { withTxRetry } from '@/lib/txRetry';
import { fromMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { ensureRoundNo, RoundNoExhaustedError } from '@/lib/roundNo';
import { reportTzOf } from '@/lib/reportTz';
import { getOrCreateSeedState } from './seed';
import type { Tenant } from '@prisma/client';
import { getGameDef } from './registry';

export class GameError extends DomainError {}

export interface PlayGameArgs {
  gameCode: string;
  userId: string;
  tenantId: string;
  currency: string;
  betAmount: bigint;
  params: Record<string, unknown>;
  /** 租户行。引擎用它算 VIP 经验 —— **不再由调用方算好传进来**:经验与打码贡献共用
   *  同一个 groupKey,而它是在这里解析的;放外面算等于要么多查一次库,要么(此前的情况)
   *  干脆不传 groupKey,让分组层静默失效。 */
  tenant?: Tenant | null;
}

// Generic instant-settle flow shared by every self-built game:
// validate -> account-status gate -> atomic { stake bet, compute provably-fair
// outcome, pay out on win, record round, bump nonce + VIP wager }.
export async function playGame(args: PlayGameArgs) {
  const def = getGameDef(args.gameCode);
  if (!def) throw new GameError('未知游戏');
  if (args.betAmount <= 0n) throw new GameError('投注金额必须大于 0');

  const paramErr = def.validate(args.params);
  if (paramErr) throw new GameError(paramErr);

  // 租户停用闸(批五方案 B):停用只关下注,提现照常 —— 闸设在这儿而不是租户解析里。
  // Fresh 版(§3.3):args.tenant 可能来自缓存,停用判定必须直读 status。
  if (await tenantSuspendedFresh(args.tenantId)) throw new GameError('本站已停止运营,余额可正常提现');

  // 敞口护栏(每租户可配,tenant.config.gameLimits;0=不限,未配=平台安全默认):
  // 单笔最高投注 + 单笔最高派彩(据本注最大倍数在下注前拒绝,防 Limbo 等无封顶倍数把庄家押爆)。
  const limits = await loadGameLimits(args.tenantId);
  // 判定收进 overBetLimit,与两个三方钱包共用同一把尺子(gameLimits.ts 注释)。
  if (overBetLimit(args.betAmount, limits.maxBetCents)) {
    throw new GameError(`单笔投注不超过 $${fromMinorUnits(limits.maxBetCents, ACCOUNT_CURRENCY)}`);
  }
  if (limits.maxPayoutCents > 0n) {
    const maxMult = def.maxMultiplier(args.params);
    const potential = (args.betAmount * BigInt(Math.round(maxMult * 10000))) / 10000n;
    if (potential > limits.maxPayoutCents) {
      throw new GameError(`单笔最高派彩不超过 $${fromMinorUnits(limits.maxPayoutCents, ACCOUNT_CURRENCY)}(请降低投注额或目标倍数)`);
    }
  }

  // Ensure the seed row exists so the FOR UPDATE below has a row to lock.
  await getOrCreateSeedState(args.userId);

  // 打码贡献要用的两样东西都在**打开下注事务之前**解析好:`recordWagering` 除奖金行外
  // 不发任何查询,一次查库失败绝不能回滚一笔真实下注(PRD `2026-09-09-wagering-live-config` §3.3e)。
  // 三态:行 key / null(已解析,未归属 → 0%) / undefined(没解析出来 → 这一维让开)。
  let venueKey: string | null | undefined;
  if (args.currency === ACCOUNT_CURRENCY) {
    try { venueKey = (await venueOfGame(args.tenantId, def.code, 'inhouse'))?.key ?? null; } catch { venueKey = undefined; }
  }
  // 租户**当前**的打码配置(2026-09-09 起实时,不再读那笔奖金发放时冻结的快照)。
  // `args.tenant` 为空 → `undefined` = 「配置取不到」那一档(100% + 一条 warn),
  // **不是**空快照 —— 那一档会让未归属的游戏 0%,方向正好相反(见 `liveWagerConfig`)。
  const wagerConfig = liveWagerConfig(args.tenant);
  // VIP 经验与打码贡献读**同一份**场馆归属(T02):上面那次 `venueOfGame` 的结果直接传下去,
  // 一笔注绝不解析两次。分开算过一次,结果是经验那边根本没传下去,那一维静默失效。
  // ⚠️ 非本位币的局走不到上面那个 if,`venueKey` 停在 `undefined` = 「没解析出来」→ 100%,
  //    那是「调用方没查」,不是「归不到场馆」,不许写成 null(两者一个 100% 一个 0%)。
  const xpDelta = vipXpDelta(args.tenant, def.code, args.betAmount, { venueKey });
  // 注单号的日期段按租户时区切(D-102)。**在下注事务外取**:带缓存,不给每注多一次查库。
  const tzOffsetMin = await reportTzOf(args.tenantId);

  try {
    return await withTxRetry(() => prisma.$transaction(async (tx) => {
      // Serialize every money-moving action for this user's seed (play + rotate):
      // lock the seed row so concurrent plays can't read the same nonce (which
      // would produce duplicate-nonce rounds and break provably-fair auditability,
      // H1), and so the account-status check + this round's insert are atomic
      // with no TOCTOU (M3). A concurrent rotateSeed takes the same lock.
      await tx.$queryRaw`SELECT id FROM "SeedState" WHERE "userId" = ${args.userId} FOR UPDATE`;

      await assertUserActive(tx, args.userId);
      // 资金保护态:挂着的玩家不许下注(2026-09-19 PO 定,原来只拦提现与三方下注)。欠款那一档账本本来就挡,
      // 这道闸真正拦的是「来历不明入账」那一档 —— 余额是正的,放它下注的话那笔钱会变成流水,
      // 再变成推荐人可提走的佣金。判定与取数只在 `fundsHold`,这里一条都不写。
      if (await fundsHoldOf(tx, args.userId)) throw new BetGateError(FUNDS_HOLD_PLAYER_MESSAGE);

      const seed = await tx.seedState.findUnique({ where: { userId: args.userId } });
      if (!seed) throw new GameError('种子状态缺失');
      const nonce = seed.nonce + 1;

      const userAcc = await getOrCreateAccount(tx, {
        tenantId: args.tenantId, type: 'USER', currency: args.currency, userId: args.userId,
      });
      const houseAcc = await getOrCreateAccount(tx, {
        tenantId: args.tenantId, type: 'HOUSE', currency: args.currency,
      });

      const outcome = def.play({
        serverSeed: seed.serverSeed,
        clientSeed: seed.clientSeed,
        nonce,
        params: args.params,
        houseEdgeBps: def.edgeBps, // per-game edge (边际下沉),不再取租户全局配置
      });

      // payout = floor(bet * multiplier), in integer minor units (4dp scale).
      const scaled = BigInt(Math.round(outcome.multiplier * 10000));
      const payout = outcome.win ? (args.betAmount * scaled) / 10000n : 0n;

      // 结果字段字典闸(地基批 2,ADR-18「不许裸 JSON」)。落库形状 = play() 的产出
      // merge 进 win/multiplier —— **这一个对象同时进 GameRound.result 和 bet.settled**,
      // 所以只在这里校验一次,两条下游拿到的必然是同一个已过闸的对象。
      // 不过就抛:整局回滚。这是设计 —— 结果形状对不上是代码错,放行只会把它推到
      // 某个下游(营销条件/AI 特征/对账)去炸,而那时已经关联不回这次改动。
      const storedResult = { ...outcome.result, win: outcome.win, multiplier: outcome.multiplier };
      assertBetResult(def.code, storedResult, 'inhouse');

      // ── 先建局 → 再发号 → 再记账(T07,PRD §3.5「自研 reference 改为注单号」· D-134 ②)──
      // 记账那两行的 reference 就是这一局的注单号,所以号必须排在记账**之前**;号的锚又是
      // 这一局的 id(D-102),所以局还要排在号之前。三步在同一个事务里:余额不足 / 发不出号 /
      // 任何一步抛出去,局、号、账一起回滚(D-109),不会留下有局没账、有号没局的半截。
      // 为什么不「先在应用里造一个 id、最后再建局」:那样 id 与建局时刻要改由应用生成,
      // 同一张表就有了两种 id 来源;先落库只多一次余额不足时必然回滚的插入,换来两者仍由库默认值给。
      const round = await tx.gameRound.create({
        data: {
          tenantId: args.tenantId, userId: args.userId, game: def.code,
          currency: args.currency, betAmount: args.betAmount, payoutAmount: payout,
          status: 'SETTLED',
          serverSeed: seed.serverSeed, serverSeedHash: seed.serverSeedHash,
          clientSeed: seed.clientSeed, nonce,
          params: args.params as object,
          result: storedResult,
        },
      });
      // 注单号(D-102 / D-124):自研一局一号,锚 = 这一局的 id。与钱、局同事务 ——
      // 发不出号就整局回滚(D-109),不会留下一局没有号的注。
      const roundNo = await ensureRoundNo(tx, {
        tenantId: args.tenantId, source: 'INHOUSE', anchorKey: round.id,
        userId: args.userId, at: round.createdAt, tzOffsetMin,
      });

      // 1) stake: user -> house
      await postJournal(tx, {
        tenantId: args.tenantId, type: 'BET',
        // 给人看的关联号 = 这一局的注单号(玩家钱包流水「编号」那一格直接显示它,D-134 ②)。
        // 下注与派彩两行同号是对的:它们是同一笔注单(PRD §3.5)。
        reference: roundNo,
        // 幂等键 = 防重复记账的锚,与给人看的 reference 是两件事。两条口径:
        //  ① 下注与派彩指向同一局,所以锚里必须编进用途:`bet:` 与 `payout:` 是两个键
        //     (schema 注释里说的那个例子);
        //  ② 锚里编的是**这颗服务器种子的承诺哈希 + nonce**,不是「玩家 + nonce」——
        //     轮换种子会把 nonce 清零(`seed.ts`),按玩家编的键在轮换后回到玩过的游戏,
        //     就撞上轮换前那一局的键 → 整局回滚、玩家看到 500(2026-09-11 实撞;PO 定改键,
        //     不改 nonce 语义 —— 可证明公平的公示与复算一个字不动)。同一颗种子下 nonce 唯一,
        //     所以「种子 + nonce」恰好是一局,仍然兜得住「同一个 nonce 记成两局」。
        //     行为由 `scripts/e2e-seed-rotate.ts` 钉住。
        idempotencyKey: `bet:${def.code}:${seed.serverSeedHash}:${nonce}`,
        metadata: { game: def.code, nonce },
        postings: [
          { account: userAcc, amount: -args.betAmount },
          { account: houseAcc, amount: args.betAmount },
        ],
      });

      // 2) payout on win: house -> user
      if (outcome.win && payout > 0n) {
        await postJournal(tx, {
          tenantId: args.tenantId, type: 'PAYOUT',
          reference: roundNo,
          idempotencyKey: `payout:${def.code}:${seed.serverSeedHash}:${nonce}`,
          metadata: { game: def.code, nonce },
          postings: [
            { account: houseAcc, amount: -payout },
            { account: userAcc, amount: payout },
          ],
        });
      }

      await tx.seedState.update({ where: { userId: args.userId }, data: { nonce } });
      await tx.user.update({
        where: { id: args.userId },
        data: {
          wageredPoints: { increment: args.betAmount }, // legacy stats
          vipXp: { increment: xpDelta }, // VIP experience (weighted turnover)
        },
      });

      // Advance any active bonus wagering (打码) atomically with the stake.
      if (args.currency === ACCOUNT_CURRENCY) {
        // refKey = 局号锚(BON-M1)。自研引擎当前没有退款路径,锚仍然要写 —— 将来真加了
        // 撤注/冲正,反转函数才有得反查;而漏写的话那些打码永远退不掉且零报错。
        await recordWagering(tx, { tenantId: args.tenantId, userId: args.userId, amountCents: args.betAmount, refKey: `game:${round.id}`, gameCode: def.code, venueKey, wagerConfig });
      }

      // bet.settled **在下注事务内 emit**(#163 / ADR-21 约束 4):它将成为返佣/返水的
      // 触发底座,post-commit + .catch 的「顺手埋点」形态意味着 emit 失败 = 静默停发。
      // 挪进事务后与钱、局、打码原子 —— 没有事件就没有这一局。失败会回滚整局:这是
      // 设计而非风险(payload 由已校验局部量构造,zod .strict() 只拦编程错误)。
      await AnalyticsEvents.betSettled(tx, {
        tenantId: args.tenantId, userId: args.userId, game: def.code, kind: 'inhouse',
        currency: args.currency, betCents: args.betAmount, payoutCents: payout,
        win: outcome.win, multiplier: outcome.multiplier, result: storedResult,
        roundId: round.id, // #166 补漏谓词
      });

      const balanceAfter = await tx.account.findUnique({ where: { id: userAcc.id } });
      // 注单号随结果带出:下注接口原样返回,结算面板显示(T07)。
      return { round, outcome, payout, balanceAfter: balanceAfter?.balance ?? 0n, roundNo };
    }));
  } catch (e) {
    if (e instanceof InsufficientFundsError) throw new GameError('余额不足');
    if (e instanceof BetGateError) throw new GameError(e.message);
    // 发号连撞(D-109 / D-123):整局已回滚,给玩家一句看得懂、可重试的话 —— 不是 500。
    if (e instanceof RoundNoExhaustedError) throw new GameError('下注失败,请重试');
    throw e;
  }
}
