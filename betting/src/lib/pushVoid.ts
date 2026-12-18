import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { tenantById, tenantTzOffsetMin, DEFAULT_TZ_OFFSET_MIN } from './tenant';
import { venueOfGame } from './venues';
import { vipXpDelta } from './vipXp';
import { rebateDateKey } from './rebate';
import { reverseRoundEffects, noteReversalAnomaly, type ReversalOutcome } from './roundReversal';
import { capsOf, providerRoundAnchor } from './providerCapabilities';
import { amountsLookLikePush, isPushVoid, PUSH_VOID_CATEGORY } from './pushVoidSpec';
import { providerRoundTotals } from './providerRoundTotals';

/**
 * 三方真人局「和局退本」的认定与冲正(PRD `docs/prd/2026-10-11-live-push-void.md`)。
 *
 * **唯一调用点**:订阅者 `push-void`(`promoSubscribers.ts`,收 `round.settled`)。实时完结、补漏、
 * 输局补计三条路径都经整局结算出口发这条事件,所以这里不会漏掉某一条。判定口径在纯层 `pushVoidSpec`。
 *
 * ⚠️ **不在派彩事务里跑**(2026-10-12 改)。第一版挂在整局结算出口里、与派彩同一事务 ——
 * 端到端实测远端库慢时冲正那几样在 5 秒内跑不完,**整个派彩事务超时回滚,玩家那一局的钱没付出去**。
 * 认定只决定「算不算流水」,绝不能拖住付钱。现在派彩先提交,这里在自己的事务里做,失败由投递重试。
 *
 * 因为晚于派彩,中间这一局可能已被取消 / 重新结算 —— 所以**按当下的行重算一次**再判
 * (`providerRoundTotals`,与事件同一个口径),事件里那两个数只用来先挡掉绝大多数局。
 * 与取消 / 重新结算之间靠**同一把局锁**串行(`FOR UPDATE` 这一局的交易行,与钱包 `ehLockRound` 同一组行、同序):
 *   · 取消先提交 → 这里重算出的投注已扣掉退回的本金,对不上派彩,不认定(取消那边已经冲过了);
 *   · 这里先提交 → 取消那边看到认定记录就不再冲,只把日结还要扣的金额减掉(`ehReverseForPlan`)。
 *
 * 认定之后做两件事,**同一事务**:
 *   ① 写认定记录(唯一键 租户 + 供应商 + 玩家 + 局号键),**写进去了才往下做** —— 同一玩家同一局的
 *      结算事件来两次 / 补漏再发一次,第二次拿到 0 行就什么都不做(VIP 经验是直接减,冲两遍会减两遍);
 *   ② 经共用冲正件冲掉实时的那几样(打码、实时返水、VIP 经验;旧逐局佣金按局冲,新按天佣金只判迟到)。
 * 日结那几样不在这里:它们每天从原始下注重算,由各自的读侧按认定记录扣(`pushVoidRead`)。
 *
 * ⚠️ 不写 REFUND 行、不动余额:钱的进出由游戏商的派彩决定,这里只决定「算不算流水」。
 */

export interface PushVoidEventInput {
  provider: string;
  tenantId: string;
  userId: string;
  /** 平台游戏码(带前缀) */
  gameCode: string;
  /** 复合局号键(`round.settled` 事件里的 `roundRef`) */
  roundKey: string;
  /** 触发这次事件的那一笔交易号 —— 拿它找回落库的裸局号 */
  txRef: string;
  /** 事件里的两个数(发事件那一刻的快照):只用来先挡掉绝大多数局,认定按锁内重算的为准 */
  betTotalCents: bigint;
  winTotalCents: bigint;
}

/** 认定事务的超时:冲正那几样要逐样开 SAVEPOINT,远端库慢时默认 5 秒不够(实测超时过一次)。 */
const PUSH_VOID_TX_TIMEOUT_MS = 15_000;

export async function applyPushVoid(i: PushVoidEventInput): Promise<void> {
  // 绝大多数局在这里就挡掉(派彩 ≠ 下注),一条查询都不发。
  if (!amountsLookLikePush(i.betTotalCents, i.winTotalCents)) return;
  // 电子游戏赢 1 倍也会走到这里 —— 先看类别,不是真人类就不开事务、不上锁。
  const game = await prisma.providerGame.findUnique({ where: { code: i.gameCode }, select: { category: true } });
  if (game?.category !== PUSH_VOID_CATEGORY) return;
  const rev = await prisma.$transaction((tx) => applyInTx(tx, i, game.category), { timeout: PUSH_VOID_TX_TIMEOUT_MS, maxWait: 5_000 });
  // 没冲成 / 迟到的部分留痕(事务外 + base client,与钱包取消路径同一个写法)。
  if (rev) await noteReversalAnomaly(i.tenantId, 'push_void', rev);
}

async function applyInTx(tx: Prisma.TransactionClient, i: PushVoidEventInput, category: string): Promise<ReversalOutcome | null> {
  const src = await tx.providerTransaction.findFirst({
    where: { provider: i.provider, tenantId: i.tenantId, userId: i.userId, txRef: i.txRef },
    select: { roundRef: true },
  });
  // 事件与这一行是同一个事务写下的,找不到 = 数据被动过。抛出去让投递行留在失败里给人看,不静默跳过。
  if (!src?.roundRef) throw new Error(`和局退本认定:找不到触发事件的那笔交易(${i.provider} ${i.txRef}),这一局没有判`);
  const rawRoundRef = src.roundRef;

  // 局锁:与钱包取消 / 重新结算的 `ehLockRound` 锁同一组行(这里是它的超集)、按 id 同序 —— 先锁后读。
  await tx.$queryRaw`
    SELECT id FROM "ProviderTransaction"
    WHERE "provider" = ${i.provider} AND "tenantId" = ${i.tenantId}
      AND "userId" = ${i.userId} AND "roundRef" = ${rawRoundRef}
    ORDER BY id
    FOR UPDATE`;

  const now = await providerRoundTotals(tx, { provider: i.provider, tenantId: i.tenantId, userId: i.userId, gameCode: i.gameCode, rawRoundRef });
  if (!isPushVoid({ betTotalCents: now.betTotalCents, winTotalCents: now.winTotalCents, gameCategory: category })) return null;

  const bets = await tx.providerTransaction.findMany({
    where: { provider: i.provider, tenantId: i.tenantId, userId: i.userId, roundRef: rawRoundRef, type: 'BET', ...now.gameCodeFilter },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { txRef: true, createdAt: true },
  });
  if (bets.length === 0) return null;
  const betAt = bets[0].createdAt;

  const created = await tx.providerRoundPushVoid.createMany({
    data: [{
      tenantId: i.tenantId, provider: i.provider, userId: i.userId, gameCode: i.gameCode,
      rawRoundRef, roundKey: i.roundKey,
      betCents: now.betTotalCents, winCents: now.winTotalCents, deductCents: now.betTotalCents, betAt,
    }],
    skipDuplicates: true,
  });
  if (created.count === 0) return null; // 已经认定过(重复事件 / 补漏重发)

  const tenant = await tenantById(i.tenantId);
  // 场馆归属与下注那条路同一个解析(带游戏商类别);查库失败按三态的「未解析」走(经验按 100% 算回退额)。
  let venueKey: string | null | undefined;
  try { venueKey = (await venueOfGame(i.tenantId, i.gameCode, 'provider', category))?.key ?? null; } catch { venueKey = undefined; }
  const dateKey = rebateDateKey(betAt, tenant ? tenantTzOffsetMin(tenant) : DEFAULT_TZ_OFFSET_MIN);
  // 打码与返水的锚与下注时逐字同源(`{codePrefix}:{betTxRef}`),拼不一样 = 冲正找不到推进行。
  const anchors = bets.map((b) => `${capsOf(i.provider).codePrefix}:${b.txRef}`);
  return reverseRoundEffects(tx, {
    tenantId: i.tenantId, userId: i.userId, reason: 'push_void',
    // 全额(比例不传 = 1/1):这一局整局不算。之后再被取消时,取消路径看到认定记录就不再冲(见 `ehReverseForPlan`)。
    wagering: { refKeys: anchors },
    vipXp: { deltaCents: vipXpDelta(tenant, i.gameCode, now.betTotalCents, { venueKey }) },
    // 旧逐局佣金(2026-09-17 之前的存量行)按局整条冲;新按天佣金由日结按认定记录扣,这里只判「是不是日结之后才认定」。
    referral: { roundAnchors: [providerRoundAnchor(i.provider, i.roundKey)], dateKey },
    rebate: { anchors, dateKey },
  });
}
