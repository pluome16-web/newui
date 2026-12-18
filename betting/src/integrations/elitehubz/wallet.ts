import 'server-only';
import { DomainError } from '@/lib/domainError';
import { parseRoundInfo } from '@/lib/roundInfoSpec';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { getOrCreateAccount, postJournal, InsufficientFundsError } from '@/lib/ledger';
import { recordLowBalance } from '@/lib/lowBalanceSignal';
import { recordWagering } from '@/lib/bonus';
import { venueOfGame } from '@/lib/venues';
import { liveWagerConfig } from '@/lib/gamePlane';
import { evaluateBetRisk, evaluateBigWin, raiseNegativeBalanceFlag } from '@/lib/risk';
import { noteRiskEvalFailure } from '@/lib/riskEvalSignal';
import { refuseIfRoundVoided } from '@/lib/providerRoundVoid';
import { recordContractDeviation } from '@/lib/providerContractDeviation';
import { projectRoundRows } from '@/lib/providerRoundStateSpec';
import { assertUserActive, BetGateError } from '@/lib/betGate';
import { tenantById, tenantSuspendedFresh, tenantTzOffsetMin, DEFAULT_TZ_OFFSET_MIN } from '@/lib/tenant';
import { vipXpDelta, addVipXpInTx, materializeVipLevel } from '@/lib/vipXp';
import { isGameAvailable } from '@/lib/games';
import { loadGameLimits, overBetLimit } from '@/lib/gameLimits';
import { getProviderGame, mintLaunchToken, ehCode, ELITEHUBZ_PROVIDER } from '@/lib/providerGames';
import { AnalyticsEvents } from '@/lib/analyticsEvents';
import { emitProviderRoundSettled } from '@/lib/providerRoundSettled';
import { findOwnProviderTx, txRefConflictVerdict } from '@/lib/walletConflict';
import { providerRoundAnchor, eventRoundRef, gameExtOf } from '@/lib/providerCapabilities';
import { deductAfterRefund } from '@/lib/pushVoidSpec';
import { reverseRoundEffects, noteReversalAnomaly } from '@/lib/roundReversal';
import { rebateDateKey } from '@/lib/rebate';
import { ensureProviderRoundNoForBet, ensureProviderRoundNo, RoundNoExhaustedError } from '@/lib/roundNo';
import { reportTzOf } from '@/lib/reportTz';
import {
  planEhRefund, planEhResettle, planEhReopenRound, EH_REOPEN_TYPE, EH_REOPEN_TYPE_DOC_EXAMPLE, EH_REFUND_TYPE,
  EH_REFUND_ORIGINAL_TYPES, resolveOriginalTxRef, resettleUnrefundedWinCount, ehReopenTypeVerdict,
  type EhRoundRow, type EhRefundPlan, type EhRefundLeg, type EhRefundRejectCode,
} from '@/lib/ehRefundSpec';
import { evaluateUnanchoredCredit, type UnanchoredCreditVerdict } from '@/lib/unanchoredCreditSpec';
import { resolveProviderTxDate, UNANCHORED_DAY_META_KEY } from '@/lib/unanchoredCreditDay';
import { providerLimitsFor, negativeBalanceThresholdFor } from '@/lib/providerLimits';
import type { ProviderLimits } from '@/lib/providerLimitsSpec';
import {
  lockUnanchoredPlayer, unanchoredDayTotalCents, noteUnanchoredCredit,
} from '@/lib/unanchoredCredit';
import { enterUnanchoredHold, enterNegativeBalanceHold, fundsHoldOf } from '@/lib/fundsHold';
import { EH_BETNSETTLE_TYPE, ehBetNSettleWinTxRef } from '@/lib/elitehubzReconcileSpec';
import { ehToCents, ehFromCents, ehVendorOf } from './spec';
import { ehCurrency } from './client';
import { ACCOUNT_CURRENCY } from '@/lib/money';

// EliteHubz 无缝钱包 · 五动词领域层(演示批,PRD 2026-08-17-elitehubz-integration.md §5.3)。
//
// 形态照 cryptogame/wallet.ts(同一套账本原语、同一套判定顺序),差异只有协议层:
// 字段 PascalCase、金额 4 位小数字符串、响应要带 Start/End/Current 三个余额快照。
//
// ── 三条与 cg 不同的实现口径 ────────────────────────────────────────────────
// ① **幂等键是保守超集** `{厂商}:{局号}:{交易号}:{类型}`(清单 7/8/10/11 未答,超集两种
//    答复下都对;落库后不回改 —— 改幂等键要动存量账目)。
// ② **余额快照存进 JournalEntry.metadata**(startBalance/endBalance)——「重复回调返回
//    首次结果」要求能回放当时的快照,事后从账本反推要按时间序扫 postings,又慢又有并列风险。
// ③ **重复回调的返回码是开关**(ELITEHUBZ_DUP_RETURNS_502,清单 7 的两种口径都实现,
//    联调确认后删掉没用的那支)。两种码携带同一份 Value。

export enum EhCode {
  ERROR = -1,
  OK = 0,
  PLAYER_NOT_FOUND = 201,
  PLAYER_INACTIVE = 202,
  SESSION_EXPIRED = 203,
  INSUFFICIENT = 301,
  STAKE_OUT_OF_RANGE = 302,
  /** 对方 §2.7 / §2.12 的退款族码表:整局在我方库里一行都没有。 */
  ROUND_NOT_FOUND = 401,
  /** 对方下注 / 派彩 / BetNSettle 码表:这一局已被退款(文档 1190 / 1309 / 2601 行)。契约对照 K-01。 */
  ROUND_REFUNDED = 403,
  /** 对方 §2.7 的退款族码表:`OriginalTransactionId` 指的那一笔不在该局里。 */
  TXN_NOT_EXIST = 501,
  DUPLICATED = 502,
  BAD_PARAMETER = 905,
  UNSUPPORTED = 906,
}

export class EhWalletError extends DomainError {
  constructor(public code: EhCode, message: string, public value?: Record<string, unknown>) {
    super(message);
  }
}

function str(v: unknown): string { return String(v ?? ''); }

function assertCurrency(currency: unknown) {
  if (currency !== undefined && currency !== null && str(currency) !== ehCurrency()) {
    throw new EhWalletError(EhCode.BAD_PARAMETER, `currency_mismatch(expect ${ehCurrency()})`);
  }
}

async function balanceCents(tenantId: string, userId: string): Promise<bigint> {
  const acc = await prisma.account.findFirst({ where: { tenantId, userId, type: 'USER', currency: ACCOUNT_CURRENCY } });
  return acc?.balance ?? 0n;
}

/** PlayerCode = 我方 userId(cuid,小写字母数字、<40 位,天然满足对方约束)。 */
async function resolvePlayer(playerCode: unknown, opts: { requireActive: boolean }) {
  const id = str(playerCode);
  if (!id) throw new EhWalletError(EhCode.BAD_PARAMETER, 'PlayerCode_missing');
  const user = await prisma.user.findUnique({ where: { id } });
  if (!user) throw new EhWalletError(EhCode.PLAYER_NOT_FOUND, 'player_not_found');
  if (opts.requireActive && user.status !== 'ACTIVE') throw new EhWalletError(EhCode.PLAYER_INACTIVE, 'player_inactive');
  return user;
}

/**
 * 对方 GameCode(如 `PRGM_xxx`)→ 我方平台码。**纯串处理:不查库、不带任何业务闸。**
 *
 * 幂等锚 `txRef` 要用它算出来,所以它**必须**排在 `findOwnTx()` 之前 —— 而它只会因
 * 「参数缺席」而拒:那是请求本身残缺,重投多少次都一样,永远不会把一笔**已受理**的
 * 交易变成失败。这正是「幂等短路之前只许参数校验与身份解析」那条口径的形状(task-16)。
 */
function parseGameCode(gameCode: unknown): { code: string; ext: string } {
  const ext = str(gameCode);
  if (!ext) throw new EhWalletError(EhCode.BAD_PARAMETER, 'GameCode_missing');
  return { code: ehCode(ext), ext };
}

/**
 * 「这款现在还能不能开**新局**」—— 平台停用闸(`ProviderGame.enabled`,后台一键)。
 *
 * 两条硬口径(task-16 / 盘点 #3,🔴 资金):
 * ① **只许下注侧调用**。派彩 / 结算完成路径一次都不许调 —— 钱是玩家赢的,与「这款还
 *    上不上架」无关,与「派彩不查冻结」同一条判据。拦住派彩的形态是:玩家赢的钱进不来、
 *    对方拿到 905 后重试或标坏账,**而我方账目看起来完全正常**。
 * ② **只许排在幂等短路之后**。排在前面的话,运营中途停用一款游戏时,一笔已经受理过的
 *    注在重投时会突然开始报错,而对方那边这注早已成局 —— 两边状态永久分叉。
 */
async function assertGameOpen(code: string) {
  const game = await getProviderGame(code);
  if (!game || !game.enabled || game.provider !== ELITEHUBZ_PROVIDER) {
    throw new EhWalletError(EhCode.BAD_PARAMETER, 'game_not_open');
  }
  return game;
}

/** 幂等键(口径 ①)。GameCode 缺席时厂商段回落 'EH' —— 仍与 pp/cg 异域,不撞既有锚。 */
function ehTxRef(gameCode: string, roundId: string, txId: string, type: number): string {
  const vendor = ehVendorOf(gameCode) ?? 'EH';
  return `${vendor}:${roundId}:${txId}:${type}`;
}

function findOwnTx(tenantId: string, userId: string, txRef: string) {
  return prisma.providerTransaction.findFirst({
    where: { provider: ELITEHUBZ_PROVIDER, tenantId, userId, txRef },
  });
}

/**
 * 作废后的入账请求被拒时**回对方哪个码**(T11 ①;2026-09-15 T01 起检查本体收进两家共用件
 * `@/lib/providerRoundVoid`,这里只剩「本家码表」这一件各家不同的事)。
 *
 * 回 **401 ROUND_NOT_FOUND**:对方码表里这一档的意思就是「这一局在我方这边不成立」,
 * 而作废之后它确实不成立了。**不回 -1 / 不回 500** —— 那两档对方会当成我方故障并重投,
 * 重投多少次结论都一样。
 */
function ehVoidedRoundError(verb: string, voidedAt: Date): EhWalletError {
  return new EhWalletError(
    EhCode.ROUND_NOT_FOUND,
    `round_voided: 这一局已于 ${voidedAt.toISOString()} 被我方人工作废、本金已退还玩家,不再受理入账(${verb})`,
  );
}

/**
 * BetNSettle 撞上**人工作废过的局**时回对方什么(2026-09-15 T07 · 契约对照 K-02)。
 *
 * 回 **403**,不回 `ehWin` 那一档的 401:BetNSettle 的码表(文档 2593–2603 行)**没有 401**,
 * 「这一局不再受理入账」在它的表里只有 403 Game Round Refunded 这一档。本金确实已经退还给玩家,语义也对得上。
 * 这里是同步构造(共用件的回调形状),当前余额由调用处补上。
 */
function ehBetNSettleVoidedError(voidedAt: Date): EhWalletError {
  return new EhWalletError(
    EhCode.ROUND_REFUNDED,
    `round_voided: 这一局已于 ${voidedAt.toISOString()} 被我方人工作废、本金已退还玩家,不再受理入账(betnsettle)`,
  );
}

/**
 * **对方自己取消过的局又来入账**时回对方什么(2026-09-15 T01 · 契约对照 K-01,裁决 D-258 ②)。
 *
 * 回 **403 Game Round Refunded**:对方下注 / 派彩 / BetNSettle 三张码表都有这一档(文档 1190 / 1309 / 2601 行),
 * 并要求带「退款那笔的起止余额」+ 当前余额。起止余额从退款那张凭证的 metadata 快照里取(与重复回调回放同一处);
 * 取不到时只回当前余额 —— 码本身对方就认得,缺快照不改变「拒收」这件事。
 *
 * **与人工作废的 401 分开**:人工作废是我方单方面动作,401「这一局在我方不成立」;这里是对方自己退过款,
 * 它的码表里正好有专门那一档。局内一行下注都没有的重新结算仍回 401(`NO_BET`,「局不存在」那一档)。
 */
async function ehRefundedRoundError(
  tenantId: string, userId: string, refundJournalEntryId: string | null, verb: string,
): Promise<EhWalletError> {
  const current = await balanceCents(tenantId, userId);
  let snap: { start: bigint; end: bigint } | null = null;
  if (refundJournalEntryId) {
    const entry = await prisma.journalEntry.findUnique({ where: { id: refundJournalEntryId }, select: { metadata: true } });
    const m = entry?.metadata as { startBalance?: string; endBalance?: string } | null;
    if (m?.startBalance !== undefined && m?.endBalance !== undefined) snap = { start: BigInt(m.startBalance), end: BigInt(m.endBalance) };
  }
  return new EhWalletError(
    EhCode.ROUND_REFUNDED,
    `round_refunded: 这一局已被对方取消、本金已退还玩家,不再受理入账(${verb})`,
    {
      ...(snap ? { StartBalance: ehFromCents(snap.start), EndBalance: ehFromCents(snap.end) } : {}),
      CurrentBalance: ehFromCents(current),
    },
  );
}

/**
 * 「玩家必须是正常状态」—— **只许排在幂等短路之后**(2026-09-15,T01 · 盘点 #5)。
 *
 * 此前这一条藏在 `resolvePlayer(…, { requireActive: true })` 里、排在幂等短路之前:
 * 首次扣款成功但响应丢了,期间运营封了这个号,对方重投拿到 202,判这注失败,而我方已扣钱 ——
 * 两边永久分叉。拆开之后解析身份(查无此人 = 201,重投结论不变)仍在前,判状态挪到后面。
 * 事务内那道 `assertUserActive` 复检不动(冻结在请求中途落地也要拦住)。
 */
function ehAssertActive(user: { status: string }): void {
  if (user.status !== 'ACTIVE') throw new EhWalletError(EhCode.PLAYER_INACTIVE, 'player_inactive');
}

/**
 * **重复完结**:这一局已经结算过,而且结算之后一个字节都没动过(T11 ③,盘点 #11)。
 *
 * 形态:对方先发 `Win`(带 `CompleteRound=true`)派了彩、我方发出 `round.settled`;
 * 随后它又发一次 `/complete`,还带着 `TotalPayout`。今天第二次会**再入一次账** ——
 * 而返佣的整轮锚(roundId)已经按第一次的净亏计提过了,第二次不会重算,
 * 于是**佣金按一个偏大的净亏发出去**(盘点 #11 的实质,不是「余额多了」那么简单)。
 *
 * ⚠️ **判据故意收得很窄:结算之后这一局没有任何新行**。宽一格(「只要结算过就拒」)
 * 会把一条正常路径挡死:取消整局 → 重开局(`/reopenround` 把注重新扣回去)之后,
 * 这一局要重新走完结,而返佣计提行在冲正时已被删掉、正等着新的 `round.settled` 重算 ——
 * 拒掉那次完结 = 玩家少拿钱、推广人少拿佣金,**而且完全静默**。
 * **这条"正等着重算"本身也曾经是静默的(L-131)**:重算复用的是稳定幂等键
 * `ref:{roundId}:{level}`,而冲正只删 `ReferralEarning`、不删 `RewardGrant`(那是
 * 「这把键发过」的永久记录),于是重算被自己的幂等挡住、佣金恒为 0。
 * 2026-09-15,T06 改成代次键(`referrals.ts` 的 `referralGrantGeneration`)后已解决——
 * 同一场景改前代码实测佣金 $0,改后实测按新净额正确重算(见
 * `docs/campaigns/2026-09-15-三方游戏修复/verify/t06/`)。
 * 重开局会写新行(redeductBet 的 BET 腿),所以「有没有新行」正好把两种形态分开。
 * 多笔派彩之后再来完结同理落在「有新行」那一侧,照常受理。
 */
async function ehSettledWithNothingSince(
  tx: Prisma.TransactionClient,
  tenantId: string, userId: string, gameCode: string, roundRef: string, eventRef: string,
): Promise<Date | null> {
  const settled = await tx.analyticsEvent.findFirst({
    where: {
      tenantId, userId, type: 'round.settled',
      payload: { path: ['roundRef'], equals: eventRef },
    },
    orderBy: { occurredAt: 'desc' },
    select: { occurredAt: true },
  });
  if (!settled) return null;
  const newer = await tx.providerTransaction.findFirst({
    where: {
      provider: ELITEHUBZ_PROVIDER, tenantId, userId, gameCode, roundRef,
      createdAt: { gt: settled.occurredAt },
    },
    select: { id: true },
  });
  return newer ? null : settled.occurredAt;
}

interface BalanceSnap { start: bigint; end: bigint }

/** 重复回调:回放首次快照(口径 ②③)。 */
async function replayDuplicate(tenantId: string, userId: string, existing: { journalEntryId: string | null }) {
  let snap: BalanceSnap | null = null;
  if (existing.journalEntryId) {
    const entry = await prisma.journalEntry.findUnique({ where: { id: existing.journalEntryId } });
    const m = entry?.metadata as { startBalance?: string; endBalance?: string } | null;
    if (m?.startBalance !== undefined && m?.endBalance !== undefined) {
      snap = { start: BigInt(m.startBalance), end: BigInt(m.endBalance) };
    }
  }
  const current = await balanceCents(tenantId, userId);
  const dupAs502 = process.env.ELITEHUBZ_DUP_RETURNS_502 === '1';
  return {
    code: dupAs502 ? EhCode.DUPLICATED : EhCode.OK,
    value: {
      StartBalance: ehFromCents(snap?.start ?? current),
      EndBalance: ehFromCents(snap?.end ?? current),
      CurrentBalance: ehFromCents(current),
    },
  };
}

// ── auth:AuthToken 换身份(启动时我方铸的 20 位 token)──────────────────────
export async function ehAuth(body: Record<string, unknown>) {
  const token = str(body.AuthToken);
  if (!token) throw new EhWalletError(EhCode.SESSION_EXPIRED, 'AuthToken_missing');
  const row = await prisma.providerGameToken.findUnique({ where: { token } });
  if (!row || row.provider !== ELITEHUBZ_PROVIDER) throw new EhWalletError(EhCode.SESSION_EXPIRED, 'token_invalid');
  if (row.expiresAt < new Date()) throw new EhWalletError(EhCode.SESSION_EXPIRED, 'token_expired');
  const user = await prisma.user.findUnique({ where: { id: row.userId } });
  if (!user) throw new EhWalletError(EhCode.PLAYER_NOT_FOUND, 'player_not_found');
  if (user.status !== 'ACTIVE') throw new EhWalletError(EhCode.PLAYER_INACTIVE, 'player_inactive');
  // 纵深:token 只对铸造它的租户有效(与 cg 同一道闸)
  if (user.tenantId !== row.tenantId) throw new EhWalletError(EhCode.SESSION_EXPIRED, 'token_tenant_mismatch');
  if (!(await isGameAvailable(row.tenantId, row.gameCode))) throw new EhWalletError(EhCode.BAD_PARAMETER, 'game_not_open');
  const cash = await balanceCents(row.tenantId, row.userId);
  return {
    PlayerCode: user.id,
    Nickname: user.username,
    SessionToken: token,
    Currency: ehCurrency(),
    Balance: ehFromCents(cash),
    City: '', Country: '', Ip: '',
  };
}

// ── balance:查余额 ──────────────────────────────────────────────────────────
export async function ehBalance(body: Record<string, unknown>) {
  const user = await resolvePlayer(body.PlayerCode, { requireActive: true });
  return {
    SessionToken: str(body.SessionToken),
    Balance: ehFromCents(await balanceCents(user.tenantId, user.id)),
  };
}

// ── deduct:扣款(演示批只收 Type 1 Bet)─────────────────────────────────────
export async function ehDeduct(body: Record<string, unknown>) {
  const type = Number(body.Type);
  // Gift(7)语义未明、Reserve/ReserveBet(10/12)是预留流程 —— 演示批明确拒绝,
  // 绝不静默当普通扣款收下(收下 = 语义错到账本里,比拒绝贵一个量级)。上生产前补。
  if (type !== 1) throw new EhWalletError(EhCode.UNSUPPORTED, `deduct_type_${type}_not_supported_yet`);
  const roundId = str(body.GameRoundId);
  const txId = str(body.TransactionId);
  if (!roundId || !txId) throw new EhWalletError(EhCode.BAD_PARAMETER, 'GameRoundId/TransactionId_missing');
  // 只解析身份(201 查无此人);「是不是正常状态」挪到幂等短路之后判(盘点 #5,见 `ehAssertActive`)。
  const user = await resolvePlayer(body.PlayerCode, { requireActive: false });

  const { cents: amount, residualTenThousandths } = ehToCents(str(body.Amount));
  if (amount <= 0n) throw new EhWalletError(EhCode.BAD_PARAMETER, 'Amount_not_positive');
  if (residualTenThousandths !== 0) {
    // 3/4 位小数落到分以下:演示批只记日志(清单 18b 在问会不会真出现;PRD §2 简化项)
    console.log(`[elitehubz] deduct 金额有分下残差 ${residualTenThousandths}/10000, tx=${txId}`);
  }

  const game = parseGameCode(body.GameCode);
  const txRef = ehTxRef(game.ext, roundId, txId, type);

  const existing = await findOwnTx(user.tenantId, user.id, txRef);
  if (existing) return replayDuplicate(user.tenantId, user.id, existing);

  // 结算币种 + 玩家状态,**两道都在幂等短路之后**(2026-09-15 T01 · 盘点 #5):
  // 改了结算币种 / 运营中途封号时,已受理的注重投仍返回首次结果,不与对方分叉;新下注照拒。
  assertCurrency(body.Currency);
  ehAssertActive(user);

  // 平台停用闸 + 租户上架闸,**两道都在幂等短路之后**(task-16,与单笔上限同一口径):
  // 运营中途停用/下架一款游戏时,已受理的注重投仍返回首次结果,不与对方分叉。
  const row = await assertGameOpen(game.code);
  if (!(await isGameAvailable(user.tenantId, game.code))) throw new EhWalletError(EhCode.BAD_PARAMETER, 'game_not_shelved');

  // 单笔上限。**必须在幂等短路之后**(运营中途调低上限,已受理的注重投仍返回首次结果 ——
  // `test/betLimits.test.ts` 的既有口径)。对方码表有专码 302,不用像 cg 那样借道参数错。
  const { maxBetCents } = await loadGameLimits(user.tenantId);
  if (overBetLimit(amount, maxBetCents)) {
    throw new EhWalletError(EhCode.STAKE_OUT_OF_RANGE, 'stake_out_of_range');
  }

  const tenant = await tenantById(user.tenantId);
  // 租户停用闸(批五方案 B):同 cg 口径 —— 幂等短路之后拒新注;对方有专码形态,
  // 用 PLAYER_INACTIVE(玩家侧不可下注)最贴近"站点停运"的语义。
  if (await tenantSuspendedFresh(user.tenantId)) throw new EhWalletError(EhCode.PLAYER_INACTIVE, 'tenant_suspended');

  // 资金保护态(T08,PRD §3.3):挂着保护态的玩家**不许再下注**。判定单源 `fundsHoldSpec`,
  // 取数单源 `fundsHold.fundsHoldOf` —— 这里一条判定都不写。
  //
  // ⚠️ 三条口径,每一条都有一个安静的错法:
  // ① **必须在幂等短路之后**(与上限闸、停用闸同一口径):运营在中途放行/挂上保护态时,
  //    一笔已受理的注重投仍要回首次结果,否则我方报错而对方已成局,两边永久分叉;
  // ② 回 **202 玩家不可用**,不是 301 余额不足 —— 保护态跟钱够不够没关系,
  //    回 301 会让对方把"没钱"回给玩家,而玩家充了钱照样不能下注;
  // ③ **绝不顺手落低余额信号**(`recordLowBalance`):那条信号会让我方页面退全屏 + 弹充值,
  //    而充值解不开这种冻结 —— 玩家会一直充,一直被拒。
  if (await fundsHoldOf(prisma, user.id)) {
    throw new EhWalletError(EhCode.PLAYER_INACTIVE, 'player_funds_hold');
  }
  // 打码贡献按**场馆**取价(T09)。**在事务外**解析、best-effort ——
  // 一次场馆查库失败绝不能回滚一笔已经被对方受理的下注。
  let venueKey: string | null | undefined;
  try { venueKey = (await venueOfGame(user.tenantId, game.code, 'provider', row.category))?.key ?? null; } catch { venueKey = undefined; }
  // 租户**当前**的打码配置(2026-09-09 起实时,不再读那笔奖金发放时冻结的快照)。
  // 同样在事务外:`recordWagering` 除奖金行外不发任何查询(PRD `2026-09-09-wagering-live-config` §3.3e)。
  // `tenant` 为 null → `undefined` = 「配置取不到」那一档(100% + 一条 warn),**不是空快照**。
  const wagerConfig = liveWagerConfig(tenant);
  // 经验与打码读**同一份**归属(T02):上面那次解析的结果直接传下去,一笔注不查两次。
  const xpDelta = vipXpDelta(tenant, game.code, amount, { venueKey });
  // 注单号的日期段按租户时区切。**事务外取**(带缓存),与上面几样准备同一条纪律。
  const tz = await reportTzOf(user.tenantId);
  // 局内明细(玩法 / 选项 / 赔率 / 线数 / 对局画面链接)——**解析在事务之外**。
  // 那是对方的可选展示信息,解析函数对任意输入都不抛(`roundInfoSpec` 文件头);
  // 放进事务里的话,一旦它出错,Postgres 会 ABORT 整个事务、`catch` 也救不回来
  // (ADR-21 约束 1),结果是一笔正常下注因为一个纯展示字段而失败。
  const roundInfo = parseRoundInfo(body.GameRoundInfo);
  // 下注 IP / 设备(PRD §3.2)。**事务外查**,与上面几样同一条纪律。
  //
  // ⚠️ **这是有损归属,别当成逐注 IP。** 对方的 deduct 回调**不带 SessionToken**
  // (文档 v1.20.2 §2.5 的请求字段表里没有这一项),所以拿不到「这一注属于哪一次启动」。
  // 这里取的是「该玩家最近一次启动这个游戏」留下的那张票。失败形态是明确的:
  // 玩家同时开两处(家里 + 手机)玩同一款,先开的那处下的注会被记成后开那处的 IP。
  // 页面文案必须照这个口径写,否则风控会把它当逐注 IP 用。
  // 查不到票 → 两列留空,**绝不因此让下注失败**。
  const launchRow = await prisma.providerGameToken.findFirst({
    where: { provider: ELITEHUBZ_PROVIDER, tenantId: user.tenantId, userId: user.id, gameCode: game.code },
    orderBy: { createdAt: 'desc' },
    select: { launchIp: true, launchDevice: true },
  }).catch(() => null);

  try {
    const result = await prisma.$transaction(async (tx) => {
      await assertUserActive(tx, user.id); // 冻结在请求中途落地也要拦住
      const userAcc = await getOrCreateAccount(tx, { tenantId: user.tenantId, type: 'USER', currency: ACCOUNT_CURRENCY, userId: user.id });
      const houseAcc = await getOrCreateAccount(tx, { tenantId: user.tenantId, type: 'HOUSE', currency: ACCOUNT_CURRENCY });
      const start = (await tx.account.findUnique({ where: { id: userAcc.id } }))?.balance ?? 0n;
      const entry = await postJournal(tx, {
        tenantId: user.tenantId, type: 'BET', reference: txRef,
        idempotencyKey: `wallet:${ELITEHUBZ_PROVIDER}:${txRef}`,
        metadata: {
          provider: ELITEHUBZ_PROVIDER, game: game.code, roundRef: roundId,
          // 口径 ②:快照进 metadata,重复回调回放首次结果用
          startBalance: String(start), endBalance: String(start - amount),
        },
        postings: [
          { account: userAcc, amount: -amount },
          { account: houseAcc, amount },
        ],
      });
      const betRow = await tx.providerTransaction.create({
        data: {
          provider: ELITEHUBZ_PROVIDER, tenantId: user.tenantId, userId: user.id, type: 'BET',
          gameCode: game.code, roundRef: roundId, txRef, amount, currency: ehCurrency(),
          journalEntryId: entry.id, roundInfo: (roundInfo ?? undefined) as Prisma.InputJsonValue | undefined,
          betIp: launchRow?.launchIp ?? null, betDevice: launchRow?.launchDevice ?? null,
        },
      });
      // 注单号(D-102 / D-124):下注那一刻发,锚从刚落库的 BET 行算;同一局的第二笔下注沿用。
      // 排在幂等短路之后;发不出号就整笔回滚、回 -1(D-123:对方会重投,而重投几乎一定成功)。
      await ensureProviderRoundNoForBet(tx, betRow, tz);
      await AnalyticsEvents.betPlaced(tx, {
        tenantId: user.tenantId, userId: user.id, game: game.code,
        txRef, roundRef: roundId, betCents: amount, currency: ACCOUNT_CURRENCY, provider: ELITEHUBZ_PROVIDER,
      });
      // 打码不是自动的(PRD 二审 P0-1):不调这一行,玩家打码永远不涨、提现被卡、零报错
      await recordWagering(tx, { tenantId: user.tenantId, userId: user.id, amountCents: amount, refKey: `eh:${txRef}`, gameCode: game.code, venueKey, wagerConfig });
      await addVipXpInTx(tx, user.id, xpDelta);
      const after = (await tx.account.findUnique({ where: { id: userAcc.id } }))?.balance ?? 0n;
      return {
        code: EhCode.OK,
        value: {
          GameRoundId: roundId, TransactionId: txId, ExternalTransactionId: entry.id,
          ProcessAt: new Date().toISOString(),
          StartBalance: ehFromCents(start), EndBalance: ehFromCents(after), CurrentBalance: ehFromCents(after),
        },
      };
    });
    try { if (tenant) await evaluateBetRisk({ tenant, userId: user.id, currency: ACCOUNT_CURRENCY, betAmount: amount }); } catch (e) { await noteRiskEvalFailure('bet', user.tenantId, e); }
    try { if (tenant) await materializeVipLevel(tenant, user.id); } catch { /* best-effort */ }
    return result;
  } catch (e) {
    if (e instanceof InsufficientFundsError) {
      // 余额不足的信号(task-02):玩家页面据此退全屏 + 弹充值。best-effort、不动账、在幂等短路之后。
      await recordLowBalance({ tenantId: user.tenantId, userId: user.id, provider: ELITEHUBZ_PROVIDER });
      // 对方契约:301 时 Value 只带 CurrentBalance(2.5 的错误码表)
      throw new EhWalletError(EhCode.INSUFFICIENT, 'insufficient_fund', {
        CurrentBalance: ehFromCents(await balanceCents(user.tenantId, user.id)),
      });
    }
    if (e instanceof BetGateError) throw new EhWalletError(EhCode.PLAYER_INACTIVE, 'player_inactive');
    // 发号连撞(D-123):我方内部错误那一档(-1)—— 撞号纯随机,对方重投一次几乎一定成功;
    // 回「拒绝」类码(参数错 / 超限)反而给玩家一个误导性的失败原因。整笔已回滚,一分没扣。
    if (e instanceof RoundNoExhaustedError) throw new EhWalletError(EhCode.ERROR, 'round_no_exhausted');
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      // 撞唯一约束先查归属:自己的重复 → 回放首次;**他人的交易号绝不装成功**
      // (事务已整体回滚、一分没扣,回成功 = 玩家免费下注)。资金规则红线。
      const own = await findOwnProviderTx(ELITEHUBZ_PROVIDER, user.tenantId, user.id, txRef);
      if (txRefConflictVerdict(own) === 'own') return replayDuplicate(user.tenantId, user.id, own!);
      throw new EhWalletError(EhCode.BAD_PARAMETER, 'txRef_conflict');
    }
    throw e;
  }
}

// ── betnsettle:一次回调完成下注 + 派彩(对方 §2.18,Type 19)──────────────────
//
// 2026-09-15 战役「三方游戏修复」T07 · 契约对照 K-02(裁决 D-260 / D-265)。对方把一注的下注与派彩合成一次回调,
// 按净额(派彩 − 下注)动玩家余额,并立即完结这一局(`CreditToWallet` / `CompleteRound` 文档写「Always is true」)。
//
// ── 与 `ehDeduct` + `ehWin` 两条路的关系(合入清单第 6 条「两套并存」)────────────────
// **共用(只有一份)**:每一道检查本身都调同一个函数(可玩性闸 / 上架 / 单笔上限 / 租户停用 / 资金保护态 /
//   冻结 / 作废与对方取消);记账原语与凭证形状(BET = USER−/HOUSE+,PAYOUT 反向);副作用函数(注单号 / 下注事件 /
//   打码 / VIP 经验 / 整局结算事件 / 下注风控 / 大额中奖风控 / 等级物化);幂等锚拼法(`ehTxRef`,派彩行后缀在
//   `elitehubzReconcileSpec`);撞唯一约束先查归属(`txRefConflictVerdict`)。
// **刻意不同**:
//   ① 检查的**排列**写在本函数体里、不抽共用件 —— 守卫按「函数体内的调用点排在防重复之后」逐入口钉,抽走就看不到;
//   ② 余额不足按**下注额**判(文档注释原文「If the BetAmount is greater than the player's balance … 301」):
//      一次回调记**两张**凭证、下注那张在前,防穿透天然在下注那一步拦住,派彩再多也救不回来;
//   ③ 人工作废与对方取消**都回 403** —— 本动词的码表没有 401;
//   ④ 重复回调的快照记在下注那张凭证上,记的是**这一次回调**的首次响应(终值已含派彩)。
// **何时收敛**:下注侧的事务外准备(场馆 / 打码配置 / 经验 / 局内明细 / 启动 IP)若在第三个入口再出现一次,
//   抽成共用准备函数;检查的排列仍留在各入口函数体里。
export async function ehBetNSettle(body: Record<string, unknown>) {
  // ── 参数(防重复之前只许参数校验与身份解析;重投多少次结论都一样)──
  const type = Number(body.Type);
  if (type !== EH_BETNSETTLE_TYPE) {
    throw new EhWalletError(EhCode.BAD_PARAMETER, `betnsettle_type_must_be_${EH_BETNSETTLE_TYPE}`);
  }
  const roundId = str(body.GameRoundId);
  const txId = str(body.TransactionId);
  if (!roundId || !txId) throw new EhWalletError(EhCode.BAD_PARAMETER, 'GameRoundId/TransactionId_missing');
  // 文档写「Always is true」。真传了 false 是「不入账 / 不完结」还是照常处理,文档没说 ——
  // 先按**拒收**做(一分不动),口径待 PO 定(T07 回报 ③)。缺席按 true(文档把它们标成选填)。
  if (body.CreditToWallet === false || body.CompleteRound === false) {
    throw new EhWalletError(EhCode.BAD_PARAMETER, 'betnsettle_CreditToWallet_and_CompleteRound_must_be_true');
  }
  const user = await resolvePlayer(body.PlayerCode, { requireActive: false });
  // 金额串认不出 → `EhAmountFormatError`,路由回 905(终态,不是 -1)。
  const bet = ehToCents(str(body.BetAmount));
  const win = ehToCents(str(body.WinAmount));
  if (bet.cents <= 0n) throw new EhWalletError(EhCode.BAD_PARAMETER, 'BetAmount_not_positive');
  if (win.cents < 0n) throw new EhWalletError(EhCode.BAD_PARAMETER, 'WinAmount_negative');
  const betCents = bet.cents;
  const winCents = win.cents;
  if (bet.residualTenThousandths !== 0 || win.residualTenThousandths !== 0) {
    console.log(`[elitehubz] betnsettle 金额有分下残差 bet=${bet.residualTenThousandths} win=${win.residualTenThousandths}(万分位), tx=${txId}`);
  }
  const game = parseGameCode(body.GameCode);
  // 下注那一行拿规范锚 —— 防重复查的就是它(派彩为 0 时不落派彩行,下注行永远在)。
  const txRef = ehTxRef(game.ext, roundId, txId, type);

  const existing = await findOwnTx(user.tenantId, user.id, txRef);
  if (existing) return replayDuplicate(user.tenantId, user.id, existing);

  const winTxRef = ehBetNSettleWinTxRef(txRef);
  // ── 下注侧的检查,**全部在防重复之后**(与 `ehDeduct` 同一组函数、同一个顺序)──
  // 运营中途改结算币种 / 封号 / 停用下架 / 调低上限 / 停站 / 挂保护态时,已受理的那一笔重投仍回首次结果,
  // 不与对方永久分叉;新来的一笔照拒。
  assertCurrency(body.Currency);
  ehAssertActive(user);
  const row = await assertGameOpen(game.code);
  if (!(await isGameAvailable(user.tenantId, game.code))) throw new EhWalletError(EhCode.BAD_PARAMETER, 'game_not_shelved');
  // 单笔上限**按下注额判**。超限回 302,与 `ehDeduct` 一致(D-265 ①);对方 BetNSettle 码表里没有 302,已进去函。
  const { maxBetCents } = await loadGameLimits(user.tenantId);
  if (overBetLimit(betCents, maxBetCents)) {
    throw new EhWalletError(EhCode.STAKE_OUT_OF_RANGE, 'stake_out_of_range');
  }
  const tenant = await tenantById(user.tenantId);
  if (await tenantSuspendedFresh(user.tenantId)) throw new EhWalletError(EhCode.PLAYER_INACTIVE, 'tenant_suspended');
  // 资金保护态回 202,**绝不**落低余额信号(充值解不开这种冻结),口径同 `ehDeduct`。
  if (await fundsHoldOf(prisma, user.id)) {
    throw new EhWalletError(EhCode.PLAYER_INACTIVE, 'player_funds_hold');
  }
  // 作废 / 对方已取消:派彩那一半往玩家口袋打钱,局已不成立时照付就是双付。两档都回 403(见 `ehBetNSettleVoidedError`)。
  // 局内一笔下注都没有是这个动词的**正常形态**(它自己带着下注来),所以不记「派彩无下注」那条契约偏离。
  await refuseIfRoundVoided({
    provider: ELITEHUBZ_PROVIDER, tenantId: user.tenantId, userId: user.id,
    gameCode: game.code, roundRef: roundId, txRef, verb: 'betnsettle', cents: winCents,
  }, (at) => ehBetNSettleVoidedError(at), {
    rejectRefunded: (jid) => ehRefundedRoundError(user.tenantId, user.id, jid, 'betnsettle'),
  }).catch(async (e: unknown) => {
    // 人工作废那一档的错误是同步构造的,拿不到余额;对方码表要求 403 带当前余额,这里补上。
    if (e instanceof EhWalletError && e.code === EhCode.ROUND_REFUNDED && e.value === undefined) {
      e.value = { CurrentBalance: ehFromCents(await balanceCents(user.tenantId, user.id)) };
    }
    throw e;
  });

  // ── 事务外的准备(与 `ehDeduct` 同一条纪律:任何一样查库失败都不许回滚一笔对方已受理的回调)──
  let venueKey: string | null | undefined;
  try { venueKey = (await venueOfGame(user.tenantId, game.code, 'provider', row.category))?.key ?? null; } catch { venueKey = undefined; }
  const wagerConfig = liveWagerConfig(tenant);
  // 打码 / VIP 经验 / 返水都按**下注额**计(与 `ehDeduct` 同);返佣与每局活动经整局结算事件按净输赢计(与 `ehWin` 同)。
  const xpDelta = vipXpDelta(tenant, game.code, betCents, { venueKey });
  const tz = await reportTzOf(user.tenantId);
  const roundInfo = parseRoundInfo(body.GameRoundInfo);
  // 下注 IP / 设备:有损归属(对方回调不带 SessionToken),口径同 `ehDeduct`,查不到留空、绝不让回调失败。
  const launchRow = await prisma.providerGameToken.findFirst({
    where: { provider: ELITEHUBZ_PROVIDER, tenantId: user.tenantId, userId: user.id, gameCode: game.code },
    orderBy: { createdAt: 'desc' },
    select: { launchIp: true, launchDevice: true },
  }).catch(() => null);

  try {
    const result = await prisma.$transaction(async (tx) => {
      await assertUserActive(tx, user.id); // 冻结在请求中途落地也要拦住
      const userAcc = await getOrCreateAccount(tx, { tenantId: user.tenantId, type: 'USER', currency: ACCOUNT_CURRENCY, userId: user.id });
      const houseAcc = await getOrCreateAccount(tx, { tenantId: user.tenantId, type: 'HOUSE', currency: ACCOUNT_CURRENCY });
      const start = (await tx.account.findUnique({ where: { id: userAcc.id } }))?.balance ?? 0n;
      const final = start - betCents + winCents;
      // ① 下注那张凭证**在前**:防穿透按下注额拦 —— 余额 $5、下注 $10、派彩 $20 在这一步就抛余额不足,整笔回滚。
      const betEntry = await postJournal(tx, {
        tenantId: user.tenantId, type: 'BET', reference: txRef,
        idempotencyKey: `wallet:${ELITEHUBZ_PROVIDER}:${txRef}`,
        metadata: {
          provider: ELITEHUBZ_PROVIDER, game: game.code, roundRef: roundId, kind: 'betnsettle',
          betCents: String(betCents), winCents: String(winCents),
          // 口径 ②:快照是**这一次回调**的首次响应(终值含派彩),重复回调按它回放。
          startBalance: String(start), endBalance: String(final),
        },
        postings: [
          { account: userAcc, amount: -betCents },
          { account: houseAcc, amount: betCents },
        ],
      });
      const betRow = await tx.providerTransaction.create({
        data: {
          provider: ELITEHUBZ_PROVIDER, tenantId: user.tenantId, userId: user.id, type: 'BET',
          gameCode: game.code, roundRef: roundId, txRef, amount: betCents, currency: ehCurrency(),
          journalEntryId: betEntry.id, roundInfo: (roundInfo ?? undefined) as Prisma.InputJsonValue | undefined,
          betIp: launchRow?.launchIp ?? null, betDevice: launchRow?.launchDevice ?? null,
        },
      });
      await ensureProviderRoundNoForBet(tx, betRow, tz);
      await AnalyticsEvents.betPlaced(tx, {
        tenantId: user.tenantId, userId: user.id, game: game.code,
        txRef, roundRef: roundId, betCents, currency: ACCOUNT_CURRENCY, provider: ELITEHUBZ_PROVIDER,
      });
      await recordWagering(tx, { tenantId: user.tenantId, userId: user.id, amountCents: betCents, refKey: `eh:${txRef}`, gameCode: game.code, venueKey, wagerConfig });
      await addVipXpInTx(tx, user.id, xpDelta);
      // ② 派彩:0 元照 `ehWin` 的口径 —— 不记分录、不写流水行(完结事件照发,见下)。
      if (winCents > 0n) {
        const winEntry = await postJournal(tx, {
          tenantId: user.tenantId, type: 'PAYOUT', reference: winTxRef,
          idempotencyKey: `wallet:${ELITEHUBZ_PROVIDER}:${winTxRef}`,
          metadata: {
            provider: ELITEHUBZ_PROVIDER, game: game.code, roundRef: roundId, kind: 'betnsettle',
            startBalance: String(start - betCents), endBalance: String(final),
          },
          postings: [
            { account: houseAcc, amount: -winCents },
            { account: userAcc, amount: winCents },
          ],
        });
        // 派彩行是**原始**派彩(不回指下注行):回指的话它在冲抵投影里会被当成「把冲抵反过来」的腿。
        await tx.providerTransaction.create({
          data: {
            provider: ELITEHUBZ_PROVIDER, tenantId: user.tenantId, userId: user.id, type: 'WIN',
            gameCode: game.code, roundRef: roundId, txRef: winTxRef, amount: winCents, currency: ehCurrency(),
            journalEntryId: winEntry.id, roundInfo: (roundInfo ?? undefined) as Prisma.InputJsonValue | undefined,
          },
        });
      }
      // ③ 这一局就此完结:与记账同事务发整局结算事件(按这一局全部 BET / WIN 行聚合 —— 与普通下注混用的局也算对)。
      await emitRoundSettled(tx, user.tenantId, user.id, game, roundId, txRef);
      const after = (await tx.account.findUnique({ where: { id: userAcc.id } }))?.balance ?? 0n;
      return {
        code: EhCode.OK,
        value: {
          GameRoundId: roundId, TransactionId: txId, ExternalTransactionId: betEntry.id,
          ProcessAt: new Date().toISOString(),
          StartBalance: ehFromCents(start), EndBalance: ehFromCents(after), CurrentBalance: ehFromCents(after),
        },
      };
    });
    try { if (tenant) await evaluateBetRisk({ tenant, userId: user.id, currency: ACCOUNT_CURRENCY, betAmount: betCents }); } catch (e) { await noteRiskEvalFailure('bet', user.tenantId, e); }
    if (winCents > 0n) {
      try { if (tenant) await evaluateBigWin({ tenant, userId: user.id, currency: ACCOUNT_CURRENCY, payoutAmount: winCents, source: `eh:${game.ext}` }); } catch (e) { await noteRiskEvalFailure('big_win', user.tenantId, e); }
    }
    try { if (tenant) await materializeVipLevel(tenant, user.id); } catch { /* best-effort */ }
    return result;
  } catch (e) {
    if (e instanceof InsufficientFundsError) {
      // 余额不足的信号:玩家页面据此退全屏 + 弹充值(与 `ehDeduct` 同)。对方码表:301 时 Value 只带 CurrentBalance。
      await recordLowBalance({ tenantId: user.tenantId, userId: user.id, provider: ELITEHUBZ_PROVIDER });
      throw new EhWalletError(EhCode.INSUFFICIENT, 'insufficient_fund', {
        CurrentBalance: ehFromCents(await balanceCents(user.tenantId, user.id)),
      });
    }
    if (e instanceof BetGateError) throw new EhWalletError(EhCode.PLAYER_INACTIVE, 'player_inactive');
    if (e instanceof RoundNoExhaustedError) throw new EhWalletError(EhCode.ERROR, 'round_no_exhausted');
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      // 撞唯一约束先查归属:自己的重复 → 回放首次;**他人的交易号绝不装成功**(整笔已回滚、一分没动)。
      const own = await findOwnProviderTx(ELITEHUBZ_PROVIDER, user.tenantId, user.id, txRef);
      if (txRefConflictVerdict(own) === 'own') return replayDuplicate(user.tenantId, user.id, own!);
      throw new EhWalletError(EhCode.BAD_PARAMETER, 'txRef_conflict');
    }
    throw e;
  }
}

// ── win:派彩(演示批只收 Type 2;Resettle(3) 拒)────────────────────────────
export async function ehWin(body: Record<string, unknown>) {
  assertCurrency(body.Currency);
  const type = Number(body.Type);
  // Type 3 Resettle 属**退款族**(它先收回该局上一笔 WIN 再派新彩,会把余额压成负)——
  // 在任何会看当下状态的闸之前分流,`ehResettle` 自己带完整的幂等短路。
  if (type === 3) return ehResettle(body);
  if (type !== 2) throw new EhWalletError(EhCode.UNSUPPORTED, `win_type_${type}_not_supported_yet`);
  const roundId = str(body.GameRoundId);
  const txId = str(body.TransactionId);
  if (!roundId || !txId) throw new EhWalletError(EhCode.BAD_PARAMETER, 'GameRoundId/TransactionId_missing');
  // 派彩不查冻结:钱是玩家赢的,冻结只拦新下注(与 PP/cg 口径一致)
  const user = await resolvePlayer(body.PlayerCode, { requireActive: false });
  const { cents: amount } = ehToCents(str(body.Amount));
  if (amount < 0n) throw new EhWalletError(EhCode.BAD_PARAMETER, 'Amount_negative');
  // 派彩**不查停用**:钱是玩家赢的,平台停用只该拦新局(task-16 / 盘点 #3)。
  // 只解析平台码,不碰目录 —— 与 PP 的 `walletWin` 同形。
  const game = parseGameCode(body.GameCode);
  const txRef = ehTxRef(game.ext, roundId, txId, type);

  const existing = await findOwnTx(user.tenantId, user.id, txRef);
  if (existing) return replayDuplicate(user.tenantId, user.id, existing);

  // CreditToWallet=false:这笔钱**不进钱包**(对方指示必须遵循)。不入账本、也不落
  // ProviderTransaction —— 落了的话,之后真正入账的那笔若沿用同一 TransactionId(清单 14b
  // 在问)会被幂等判定当重复丢弃。只留痕日志。
  if (body.CreditToWallet === false) {
    const current = await balanceCents(user.tenantId, user.id);
    console.log(`[elitehubz] win CreditToWallet=false,未入账 tx=${txId} round=${roundId} amount=${str(body.Amount)}`);
    return {
      code: EhCode.OK,
      value: {
        GameRoundId: roundId, TransactionId: txId, ExternalTransactionId: '',
        ProcessAt: new Date().toISOString(),
        StartBalance: ehFromCents(current), EndBalance: ehFromCents(current), CurrentBalance: ehFromCents(current),
      },
    };
  }

  // ① 作废之后不再受理入账(T11,🔴 双付)。**排在幂等短路之后** —— 作废前已受理的那一笔
  // 重投仍要回首次结果,否则我方报错而对方那边这笔早已成局,两边状态永久分叉。
  // 金额为 0 的那一支也走这里:0 元派彩虽然不动钱,但它可能带 `CompleteRound` 发完结事件,
  // 而在一个已作废的局上发完结 = 返佣按一个已经退掉的局重算。
  // 同一道检查的第二档(契约对照 K-01):对方自己取消过这一局 → 403。取消整局 → 重开局之后净下注回正,照常放行。
  const roundCheck = await refuseIfRoundVoided({
    provider: ELITEHUBZ_PROVIDER, tenantId: user.tenantId, userId: user.id,
    gameCode: game.code, roundRef: roundId, txRef, verb: 'win', cents: amount,
  }, (at) => ehVoidedRoundError('win', at), {
    rejectRefunded: (jid) => ehRefundedRoundError(user.tenantId, user.id, jid, 'win'),
  });
  // 局内一笔下注都没有(契约对照 K-10):文档没写派彩必须有下注 —— PO 拍板**照常入账,只计数 + 告警**。
  if (roundCheck.betRows === 0) {
    await recordContractDeviation(ELITEHUBZ_PROVIDER, 'win_without_bet', { action: 'win', roundRef: roundId, txId });
  }

  // ② 0 元派彩:**不记分录、不写流水行**,完结事件照发,回 Code 0 + 当前余额快照
  //(战役 P-8 / 盘点 #10 —— 三家三种写法收成一种,与退役前的 PP 一致)。
  // 今天会写一条 0 元 PAYOUT 凭证 + 两条 0 元 posting + 一行 0 元 WIN,玩家余额记录里
  // 因此出现「派彩 $0.00」;对方要的只是「我收到了」,那句话不需要一条分录来说。
  // ⚠️ 不落流水行 = 这一笔没有幂等锚:同一笔 0 元派彩重投会**再发一次完结事件**。
  // 那是安全的 —— `round.settled` 的唯一消费方(推广返佣)按整局锚去重,重发不会重复计提;
  // 而为了一笔零元交易去落一行锚,反过来要求它进净额登记表,代价大得多。
  if (amount === 0n) {
    const current = await balanceCents(user.tenantId, user.id);
    if (body.CompleteRound === true) {
      await emitRoundSettled(prisma, user.tenantId, user.id, game, roundId, txRef);
    }
    return {
      code: EhCode.OK,
      value: {
        GameRoundId: roundId, TransactionId: txId, ExternalTransactionId: '',
        ProcessAt: new Date().toISOString(),
        StartBalance: ehFromCents(current), EndBalance: ehFromCents(current), CurrentBalance: ehFromCents(current),
      },
    };
  }
  // 注单号补号时的日期段按租户时区切。事务外取,带缓存。
  const tz = await reportTzOf(user.tenantId);
  // 局内明细(玩法 / 选项 / 赔率 / 线数 / 对局画面链接)——**解析在事务之外**。
  // 那是对方的可选展示信息,解析函数对任意输入都不抛(`roundInfoSpec` 文件头);
  // 放进事务里的话,一旦它出错,Postgres 会 ABORT 整个事务、`catch` 也救不回来
  // (ADR-21 约束 1),结果是一笔正常下注因为一个纯展示字段而失败。
  const roundInfo = parseRoundInfo(body.GameRoundInfo);

  try {
    const result = await prisma.$transaction(async (tx) => {
      const userAcc = await getOrCreateAccount(tx, { tenantId: user.tenantId, type: 'USER', currency: ACCOUNT_CURRENCY, userId: user.id });
      const houseAcc = await getOrCreateAccount(tx, { tenantId: user.tenantId, type: 'HOUSE', currency: ACCOUNT_CURRENCY });
      const start = (await tx.account.findUnique({ where: { id: userAcc.id } }))?.balance ?? 0n;
      const entry = await postJournal(tx, {
        tenantId: user.tenantId, type: 'PAYOUT', reference: txRef,
        idempotencyKey: `wallet:${ELITEHUBZ_PROVIDER}:${txRef}`,
        metadata: {
          provider: ELITEHUBZ_PROVIDER, game: game.code, roundRef: roundId,
          startBalance: String(start), endBalance: String(start + amount),
        },
        postings: [
          { account: houseAcc, amount: -amount },
          { account: userAcc, amount },
        ],
      });
      await tx.providerTransaction.create({
        data: {
          provider: ELITEHUBZ_PROVIDER, tenantId: user.tenantId, userId: user.id, type: 'WIN',
          gameCode: game.code, roundRef: roundId, txRef, amount, currency: ehCurrency(),
          journalEntryId: entry.id, roundInfo: (roundInfo ?? undefined) as Prisma.InputJsonValue | undefined,
        },
      });
      // 注单号(D-124):派彩沿用这一局下注时的号;上线前的老局还没号、且局内有下注就补一个。
      await ensureProviderRoundNo(tx, {
        provider: ELITEHUBZ_PROVIDER, tenantId: user.tenantId, userId: user.id,
        gameCode: game.code, roundRef: roundId, txRef,
      }, tz);
      // 该局若声明完结(CompleteRound=true),与派彩同事务发 round.settled —— 返佣/返水
      // 的口子。聚合带 gameCode(能力表 compositeRoundRef=true:局号可能跨游戏撞号)。
      if (body.CompleteRound === true) {
        await emitRoundSettled(tx, user.tenantId, user.id, game, roundId, txRef);
      }
      const after = (await tx.account.findUnique({ where: { id: userAcc.id } }))?.balance ?? 0n;
      return {
        code: EhCode.OK,
        value: {
          GameRoundId: roundId, TransactionId: txId, ExternalTransactionId: entry.id,
          ProcessAt: new Date().toISOString(),
          StartBalance: ehFromCents(start), EndBalance: ehFromCents(after), CurrentBalance: ehFromCents(after),
        },
      };
    });
    try {
      const tenant = await tenantById(user.tenantId);
      if (tenant) await evaluateBigWin({ tenant, userId: user.id, currency: ACCOUNT_CURRENCY, payoutAmount: amount, source: `eh:${game.ext}` });
    } catch (e) { await noteRiskEvalFailure('big_win', user.tenantId, e); /* never break settlement */ }
    return result;
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      const own = await findOwnProviderTx(ELITEHUBZ_PROVIDER, user.tenantId, user.id, txRef);
      if (txRefConflictVerdict(own) === 'own') return replayDuplicate(user.tenantId, user.id, own!);
      throw new EhWalletError(EhCode.BAD_PARAMETER, 'txRef_conflict');
    }
    // 补号连撞(D-123):-1,对方重投 —— 整笔派彩已回滚,重投时再发一次号。
    if (e instanceof RoundNoExhaustedError) throw new EhWalletError(EhCode.ERROR, 'round_no_exhausted');
    throw e;
  }
}

// ── complete:结算完成(Type 5/6)────────────────────────────────────────────
export async function ehComplete(body: Record<string, unknown>) {
  assertCurrency(body.Currency);
  const type = Number(body.Type);
  if (type !== 5 && type !== 6) throw new EhWalletError(EhCode.UNSUPPORTED, `complete_type_${type}_not_supported`);
  const roundId = str(body.GameRoundId);
  const txId = str(body.TransactionId);
  if (!roundId || !txId) throw new EhWalletError(EhCode.BAD_PARAMETER, 'GameRoundId/TransactionId_missing');
  const user = await resolvePlayer(body.PlayerCode, { requireActive: false });
  // 结算完成同样**不查停用**(它可能带 TotalPayout 入账,是派彩的另一半)。
  const game = parseGameCode(body.GameCode);
  const txRef = ehTxRef(game.ext, roundId, txId, type);

  const existing = await findOwnTx(user.tenantId, user.id, txRef);
  if (existing) return replayDuplicate(user.tenantId, user.id, existing);

  // TotalPayout 只在 CreditToWallet=true 时入账(对方:部分游戏经 complete 一次性派彩)。
  // false/缺席 = 纯粹的「局已完结」信号:只发 round.settled,不动钱。
  const credit = body.CreditToWallet === true ? ehToCents(str(body.TotalPayout ?? '0')).cents : 0n;
  if (credit < 0n) throw new EhWalletError(EhCode.BAD_PARAMETER, 'TotalPayout_negative');

  // ① 作废之后不再受理入账(T11,🔴 双付)。与 `ehWin` 同一道闸、同一个理由、同一个位置
  //(幂等短路之后):作废前已受理的完结重投仍回首次结果。
  const roundCheck = await refuseIfRoundVoided({
    provider: ELITEHUBZ_PROVIDER, tenantId: user.tenantId, userId: user.id,
    gameCode: game.code, roundRef: roundId, txRef, verb: 'complete', cents: credit,
  }, (at) => ehVoidedRoundError('complete', at), {
    rejectRefunded: (jid) => ehRefundedRoundError(user.tenantId, user.id, jid, 'complete'),
  });
  if (roundCheck.betRows === 0) {
    await recordContractDeviation(ELITEHUBZ_PROVIDER, 'complete_without_bet', { action: 'complete', roundRef: roundId, txId });
  }

  const eventRef = eventRoundRef(ELITEHUBZ_PROVIDER, game.ext, roundId);
  // 注单号补号时的日期段按租户时区切。事务外取,带缓存。
  const tz = await reportTzOf(user.tenantId);
  // 局内明细(玩法 / 选项 / 赔率 / 线数 / 对局画面链接)——**解析在事务之外**。
  // 那是对方的可选展示信息,解析函数对任意输入都不抛(`roundInfoSpec` 文件头);
  // 放进事务里的话,一旦它出错,Postgres 会 ABORT 整个事务、`catch` 也救不回来
  // (ADR-21 约束 1),结果是一笔正常下注因为一个纯展示字段而失败。
  const roundInfo = parseRoundInfo(body.GameRoundInfo);

  try {
    // `creditedCents` = 这一次**真的**记进玩家账户的彩金(重复完结那一支为 0)。
    // 只给事务之后报大额中奖用,不进响应。
    const out = await prisma.$transaction(async (tx) => {
      // ③ 重复完结:这一局已经结算过、之后再没动静 → **不入账、不写行、不重发事件**,
      // 回 Code 0 + 当前余额(对方要的是「我收到了」)。判据见 `ehSettledWithNothingSince`。
      // **故意不落锚行**:落了的话「结算之后没有新行」就不再成立,第三次完结反而会被放行。
      const settledAt = await ehSettledWithNothingSince(tx, user.tenantId, user.id, game.code, roundId, eventRef);
      if (settledAt) {
        const now = (await tx.account.findFirst({
          where: { tenantId: user.tenantId, userId: user.id, type: 'USER', currency: ACCOUNT_CURRENCY },
          select: { balance: true },
        }))?.balance ?? 0n;
        console.log(`[elitehubz] complete 重复完结,未入账 round=${roundId} tx=${txId} settledAt=${settledAt.toISOString()}`);
        return {
          creditedCents: 0n,
          result: {
            code: EhCode.OK,
            value: {
              GameRoundId: roundId, TransactionId: txId, ExternalTransactionId: '',
              ProcessAt: new Date().toISOString(),
              StartBalance: ehFromCents(now), EndBalance: ehFromCents(now), CurrentBalance: ehFromCents(now),
            },
          },
        };
      }
      const userAcc = await getOrCreateAccount(tx, { tenantId: user.tenantId, type: 'USER', currency: ACCOUNT_CURRENCY, userId: user.id });
      const start = (await tx.account.findUnique({ where: { id: userAcc.id } }))?.balance ?? 0n;
      let entryId: string | null = null;
      if (credit > 0n) {
        const houseAcc = await getOrCreateAccount(tx, { tenantId: user.tenantId, type: 'HOUSE', currency: ACCOUNT_CURRENCY });
        const entry = await postJournal(tx, {
          tenantId: user.tenantId, type: 'PAYOUT', reference: txRef,
        idempotencyKey: `wallet:${ELITEHUBZ_PROVIDER}:${txRef}`,
          metadata: {
            provider: ELITEHUBZ_PROVIDER, game: game.code, roundRef: roundId,
            startBalance: String(start), endBalance: String(start + credit),
          },
          postings: [
            { account: houseAcc, amount: -credit },
            { account: userAcc, amount: credit },
          ],
        });
        entryId = entry.id;
      }
      // 完结锚:无论有没有钱都落行 —— complete 重投要能短路,round.settled 不重发
      await tx.providerTransaction.create({
        data: {
          provider: ELITEHUBZ_PROVIDER, tenantId: user.tenantId, userId: user.id,
          type: credit > 0n ? 'WIN' : 'COMPLETE',
          gameCode: game.code, roundRef: roundId, txRef, amount: credit, currency: ehCurrency(),
          journalEntryId: entryId, roundInfo: (roundInfo ?? undefined) as Prisma.InputJsonValue | undefined,
        },
      });
      // 注单号(D-124):完结沿用这一局下注时的号;上线前的老局还没号、且局内有下注就补一个。
      // 局内一笔下注都没有的「完结」不发号 —— 它不是注单。
      await ensureProviderRoundNo(tx, {
        provider: ELITEHUBZ_PROVIDER, tenantId: user.tenantId, userId: user.id,
        gameCode: game.code, roundRef: roundId, txRef,
      }, tz);
      await emitRoundSettled(tx, user.tenantId, user.id, game, roundId, txRef);
      const after = (await tx.account.findUnique({ where: { id: userAcc.id } }))?.balance ?? 0n;
      return {
        creditedCents: credit,
        result: {
          code: EhCode.OK,
          value: {
            GameRoundId: roundId, TransactionId: txId, ExternalTransactionId: entryId ?? '',
            ProcessAt: new Date().toISOString(),
            StartBalance: ehFromCents(start), EndBalance: ehFromCents(after), CurrentBalance: ehFromCents(after),
          },
        },
      };
    });
    // 大额中奖(庄家敞口预警):TotalPayout 是派彩的另一半,与 `ehWin` 同一个写法 ——
    // 事务提交之后、best-effort;幂等重放与撞号分支都在上面 return 掉了,走不到这里。
    // 只在这一次确实入了账时报:不入账的完结与「重复完结」那一支 `creditedCents` 为 0。
    if (out.creditedCents > 0n) {
      try {
        const tenant = await tenantById(user.tenantId);
        if (tenant) await evaluateBigWin({ tenant, userId: user.id, currency: ACCOUNT_CURRENCY, payoutAmount: out.creditedCents, source: `eh:${game.ext}` });
      } catch (e) { await noteRiskEvalFailure('big_win', user.tenantId, e); /* never break settlement */ }
    }
    return out.result;
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      const own = await findOwnProviderTx(ELITEHUBZ_PROVIDER, user.tenantId, user.id, txRef);
      if (txRefConflictVerdict(own) === 'own') return replayDuplicate(user.tenantId, user.id, own!);
      throw new EhWalletError(EhCode.BAD_PARAMETER, 'txRef_conflict');
    }
    // 补号连撞(D-123):-1,对方重投 —— 整笔完结已回滚,重投时再发一次号。
    if (e instanceof RoundNoExhaustedError) throw new EhWalletError(EhCode.ERROR, 'round_no_exhausted');
    throw e;
  }
}

/**
 * round.settled:返佣/返水/营销的口子。**改调统一出口**(2026-09-15,T06 §3.1)——
 * 五个调用点(下注扣款完结 / 派彩带完结 / `/complete` 独立完结 / 重新结算带完结 /
 * 重开局后重新完结)全部经这一个函数,不必逐处改。聚合与局键的拼法收在
 * `providerRoundSettled.emitProviderRoundSettled` 一处,本函数只负责把 EliteHubz
 * 这边的参数形状(`{code, ext}`)接到统一入参上。
 */
async function emitRoundSettled(
  tx: Prisma.TransactionClient | typeof prisma,
  tenantId: string, userId: string,
  game: { code: string; ext: string }, roundId: string, txRef: string,
) {
  await emitProviderRoundSettled(tx, {
    provider: ELITEHUBZ_PROVIDER, tenantId, userId,
    gameCode: game.code, rawRoundRef: roundId, txRef, source: 'realtime',
  });
}

// ═══════════════════════════════════════════════════════════════════════════════
// 退款族 · 区段开始(PRD §3.1;对方文档 §2.7 `/refund` 五子类型 · §2.6 Win Type 3
// Resettle · §2.12 `/reopenround`)
//
// ⚠️ **`allowNegative` 只许出现在这一段里**(守卫 `test/ehRefundWallet.test.ts` ①)。
// 「取消整局」按对方 §2.12 的示例是 `(+10 −50)` —— 退本金**并且**收回已派出的彩金,
// 玩家余额可能被压成负数,那是我方被欠的债(充值/派彩会自然抵平)。
// 多开一处 `allowNegative` 就多一处将来被照抄到非退款路径上的先例。
//
// ⚠️ **金额怎么算只有一份**:全在纯判定层 `src/lib/ehRefundSpec.ts`(已按对方四个
// Explainer 复算通过)。这一段只做**接线**:锁行 → 求「已冲抵合计」→ 喂判定 → 记账 →
// 写锚 → 冲副作用。**这里不许出现第二套金额算法**(守卫 ②);发现判定层错了要回去改它。
// ═══════════════════════════════════════════════════════════════════════════════

// ── refund:五子类型(4 取消整局 / 9 取消指定交易 / 17 收回派彩 / 8 调整 / 11 预留)──
export async function ehRefund(body: Record<string, unknown>) {
  assertCurrency(body.Currency);
  const type = Number(body.Type);
  const ctx = await ehRefundCtx(body, type);
  // 对方 `Amount` 折成分(有符号);缺字段传 null 交给判定层按子类型判该不该有。
  const raw = str(body.Amount);
  const amountCents = raw === '' ? null : ehToCents(raw).cents;
  const originalTxId = str(body.OriginalTransactionId) || null;

  const existing = await findOwnTx(ctx.user.tenantId, ctx.user.id, ctx.txRef);
  if (existing) return replayDuplicate(ctx.user.tenantId, ctx.user.id, existing);

  // Type 8 且 Amount 为正 —— **参数就能判**的那一半,不依赖判定层的结论。
  const isAdjustPositive = type === EH_REFUND_TYPE.ADJUST && amountCents !== null && amountCents > 0n;

  // N1(2026-09-15,T01b 返修,验收报告 §5.5):Adjust 正数没有前置下注,是局内派彩类的
  // 入账 —— 局已作废 / 已被对方取消(净下注为 0)时再来一笔正数调整,是「本金退了、彩金
  // 又进来」的双付形态(与 ehWin/ehResettle 同一形态)。同一个 `/refund` 端点里另外三支
  // (取消整局 Type 4 / 取消指定交易 Type 9 / 收回派彩 Type 17,退的是玩家自己的本金)方向
  // 相反,**不挂这道检查**——它们本来就是处理作废/取消场景的路径,挂上会把合法的退款流程
  // 堵死;条件只按 `isAdjustPositive` 判,不会误伤那三支。
  // **排在幂等短路之后**,与下面的无锚阈值检查(`ehPrepareUnanchored` + 事务内
  // `ehUnanchoredGate`)是两道独立的闸,互不短路 —— 两道都必须挡住,谁先谁后不改变结论。
  // 拒绝码沿用 `ehWin`/`ehResettle` 同一档(401 人工作废 / 403 对方自己取消过),
  // 三者都是 `refuseIfRoundVoided` 的直接消费方,语义与调用方是哪个动词无关。
  if (isAdjustPositive) {
    await refuseIfRoundVoided({
      provider: ELITEHUBZ_PROVIDER, tenantId: ctx.user.tenantId, userId: ctx.user.id,
      gameCode: ctx.game.code, roundRef: ctx.roundId, txRef: ctx.txRef, verb: 'refund_adjust', cents: amountCents!,
    }, (at) => ehVoidedRoundError('refund_adjust', at), {
      rejectRefunded: (jid) => ehRefundedRoundError(ctx.user.tenantId, ctx.user.id, jid, 'refund_adjust'),
    });
  }

  // Adjust 正数没有前置下注,与 `/wallet` Credit 是同一类风险 —— 它走**同一道**无锚入账闸、
  // 记进**同一个**日累计桶(T07)。准备工作(取阈值、解析对方交易时刻)在事务外做:
  // 它要读平台卡与租户配置,把库读放进资金事务里会白白拉长持锁时间。
  // 判定层最终说不需要过闸时,这份准备原样不用,不会有任何副作用。
  const unanchored = isAdjustPositive
    ? await ehPrepareUnanchored(ctx.tenant, body)
    : null;

  try {
    const out = await prisma.$transaction(async (tx) => {
      const { db, rows } = await ehLockRound(tx, ctx.scope);
      // 原交易按子类型要求的行类型精确匹配(契约对照 K-12):收回派彩只认派彩行。
      const plan = planEhRefund({
        type, amountCents, originalTxRef: resolveOriginalTxRef(rows, originalTxId, EH_REFUND_ORIGINAL_TYPES[type] ?? []), rows,
      });
      if (!plan.ok) throw ehRefundReject(plan.code, plan.message, db.length === 0);
      // 判定层说这一笔是无锚入账,而事务外没准备(参数与判定不一致)= 我方两处口径漂了。
      // 静默跳过闸的话,这条路会变成一条不受任何上限约束的发钱通道,且零信号。
      if (plan.needsUnanchoredGate && !unanchored) {
        throw new EhWalletError(EhCode.BAD_PARAMETER, 'unanchored_gate_precondition_mismatch');
      }
      const gate = plan.needsUnanchoredGate && unanchored
        ? await ehUnanchoredGate(tx, ctx.user, unanchored, plan.deltaCents)
        : null;
      const applied = await ehApplyPlan(tx, ctx, plan, unanchored?.meta);
      const heldNow = gate?.verdict.shouldHold
        ? await enterUnanchoredHold(tx, {
          userId: ctx.user.id, balanceCents: applied.after,
          negativeBalanceThresholdCents: unanchored!.limits.negativeBalanceThresholdCents,
          currentReason: ctx.user.fundsHoldReason,
        })
        : false;
      const rev = await ehReverseForPlan(tx, ctx, plan, rows);
      // 金额从判定层带出来给留痕用 —— 事务外拿不到 `plan`,而告警要说得出「这一笔多少钱」。
      return { applied, rev, gate, heldNow, creditCents: plan.deltaCents };
    });
    // 没撤成 / 追不回的部分要留痕(事务外 + base client,熬得过回滚)。
    await noteReversalAnomaly(ctx.user.tenantId, 'eh_refund', out.rev);
    if (out.gate && unanchored) {
      await ehNoteUnanchored(ctx.user, ctx.txRef, unanchored, out.gate, out.heldNow, out.creditCents);
    }
    // 大额中奖(庄家敞口预警):Type 8 Adjust 正数是局内派彩类的入账(入账登记表那一行),
    // 与 `ehWin` 同一个写法 —— 事务提交之后、best-effort。退款族三支退的是玩家自己的本金,
    // 不是游戏结果,不报;幂等重放与撞号分支在上面 return / 进 catch,走不到这里。
    if (isAdjustPositive && out.creditCents > 0n) {
      try {
        if (ctx.tenant) await evaluateBigWin({ tenant: ctx.tenant, userId: ctx.user.id, currency: ACCOUNT_CURRENCY, payoutAmount: out.creditCents, source: `eh:${ctx.game.ext}` });
      } catch (e) { await noteRiskEvalFailure('big_win', ctx.user.tenantId, e); /* never break settlement */ }
    }
    // 三个动词**各自**调一次(纪律 ②⁷:合并成「至少有一处调了」的话,漏掉其中一个
    // 动词照样绿,而漏掉的那个动词造成的欠款就永远没人知道)。
    if (out.applied.negHeldNow) await ehNoteNegativeBalance(ctx, out.applied.after);
    return ehRefundValue(ctx, out.applied);
  } catch (e) {
    return ehRefundCatch(ctx, e);
  }
}

// ── win Type 3 Resettle:先收回该局上一笔 WIN,再派新彩(同一事务)────────────
export async function ehResettle(body: Record<string, unknown>) {
  assertCurrency(body.Currency);
  const ctx = await ehRefundCtx(body, 3);
  const { cents: amount } = ehToCents(str(body.Amount));
  const refundPreviousWin = body.RefundPreviousWin === true;

  const existing = await findOwnTx(ctx.user.tenantId, ctx.user.id, ctx.txRef);
  if (existing) return replayDuplicate(ctx.user.tenantId, ctx.user.id, existing);

  // 作废过就拒(2026-09-15 T01 · 盘点 #2,PO 拍板推翻 T11「退款族不许挂」那条口径):
  // 重新结算那条「派新彩」的腿是**往玩家账户里打钱**,作废之后照付 = 本金退了、彩金又进来。
  // 与 `ehWin` 同一个共用件、同一个位置(幂等短路之后)。
  await refuseIfRoundVoided({
    provider: ELITEHUBZ_PROVIDER, tenantId: ctx.user.tenantId, userId: ctx.user.id,
    gameCode: ctx.game.code, roundRef: ctx.roundId, txRef: ctx.txRef, verb: 'resettle', cents: amount,
  }, (at) => ehVoidedRoundError('resettle', at), {
    rejectRefunded: (jid) => ehRefundedRoundError(ctx.user.tenantId, ctx.user.id, jid, 'resettle'),
  });

  try {
    const out = await prisma.$transaction(async (tx) => {
      const { db, rows } = await ehLockRound(tx, ctx.scope);
      const plan = planEhResettle({ amountCents: amount, refundPreviousWin, rows });
      if (!plan.ok) throw ehRefundReject(plan.code, plan.message, db.length === 0);
      // 契约对照 K-11:锁内数一下「还有未收回余额的派彩」有几笔 —— ≥ 2 时事务后记契约偏离(照旧只收回最后一笔)。
      const priorWins = resettleUnrefundedWinCount(rows);
      const applied = await ehApplyPlan(tx, ctx, plan);
      // 重新结算改变了这一局的净额 —— 先把按旧净额算出的返佣冲掉,
      // 再(CompleteRound 时)重发一次 round.settled 让它按新净额重算。
      const rev = await ehReverseForPlan(tx, ctx, plan, rows);
      if (body.CompleteRound === true) {
        await emitRoundSettled(tx, ctx.user.tenantId, ctx.user.id, ctx.game, ctx.roundId, ctx.txRef);
      }
      // 「派新彩」那条腿的金额(不是净额:收回旧彩再派新彩时,庄家这一次付出去的是新彩全额)。
      const payWinCents = plan.legs.reduce((s, l) => (l.kind === 'payWin' ? s + l.amountCents : s), 0n);
      return { applied, rev, priorWins, payWinCents };
    });
    // 大额中奖(庄家敞口预警):派新彩是局内派彩,与 `ehWin` 同一个写法 —— 事务提交之后、best-effort;
    // 幂等重放与撞号分支在上面 return / 进 catch,走不到这里。
    if (out.payWinCents > 0n) {
      try {
        if (ctx.tenant) await evaluateBigWin({ tenant: ctx.tenant, userId: ctx.user.id, currency: ACCOUNT_CURRENCY, payoutAmount: out.payWinCents, source: `eh:${ctx.game.ext}` });
      } catch (e) { await noteRiskEvalFailure('big_win', ctx.user.tenantId, e); /* never break settlement */ }
    }
    await noteReversalAnomaly(ctx.user.tenantId, 'eh_resettle', out.rev);
    if (refundPreviousWin && out.priorWins >= 2) {
      await recordContractDeviation(ELITEHUBZ_PROVIDER, 'resettle_multiple_prior_wins', { action: 'win', roundRef: ctx.roundId, txId: ctx.txId });
    }
    if (out.applied.negHeldNow) await ehNoteNegativeBalance(ctx, out.applied.after);
    return ehRefundValue(ctx, out.applied);
  } catch (e) {
    return ehRefundCatch(ctx, e);
  }
}

// ── reopenround:重开一个已退款的局(对方 §2.12,Type 18)────────────────────
export async function ehReopenRound(body: Record<string, unknown>) {
  assertCurrency(body.Currency);
  // 校验 `Type`(2026-09-15 T01 · 盘点 #29)。`ehRefundCtx` 只拿 18 去**拼幂等锚**,从不校验请求体里的 Type ——
  // 而签名不覆盖路径:一条「取消整局」(Type 4)的请求体被原样打到 `/reopenround`,本金就会被重扣一次。
  // 契约对照 K-05(D-258 ①,PO 拍板):文档参数表写 18、请求示例写 15 —— **两个都收**,15 另记契约偏离;其它值参数错。
  // 幂等锚恒用 18 拼:同一笔重开局对方先发 15、重投发 18,认得出是同一笔。
  const reopenType = ehReopenTypeVerdict(Number(body.Type));
  if (reopenType === 'reject') {
    throw new EhWalletError(EhCode.BAD_PARAMETER, `reopenround_type_must_be_${EH_REOPEN_TYPE}_or_${EH_REOPEN_TYPE_DOC_EXAMPLE}`);
  }
  const ctx = await ehRefundCtx(body, EH_REOPEN_TYPE);
  const restorePrevWin = body.RestorePrevWin === true;

  const existing = await findOwnTx(ctx.user.tenantId, ctx.user.id, ctx.txRef);
  if (existing) return replayDuplicate(ctx.user.tenantId, ctx.user.id, existing);
  if (reopenType === 'deviation') {
    await recordContractDeviation(ELITEHUBZ_PROVIDER, 'reopen_type_15', { action: 'reopenround', roundRef: ctx.roundId, txId: ctx.txId });
  }

  try {
    const applied = await prisma.$transaction(async (tx) => {
      const { db, rows } = await ehLockRound(tx, ctx.scope);
      const plan = planEhReopenRound({ restorePrevWin, rows });
      if (!plan.ok) throw ehRefundReject(plan.code, plan.message, db.length === 0);
      return ehApplyPlan(tx, ctx, plan);
    });
    if (applied.negHeldNow) await ehNoteNegativeBalance(ctx, applied.after);
    return ehRefundValue(ctx, applied);
  } catch (e) {
    return ehRefundCatch(ctx, e);
  }
}
// ── 退款族共用件(放在三个动词之后,与 `emitRoundSettled` 同一个文件惯例)──────
//
// ⚠️ 位置是**有意的**:守卫按「上一个 `export async function` 到下一个」切函数体,
// 这些共用件里有 `allowNegative`,落在 `ehComplete` 之后就会被算进结算完成那一段,
// 而那条守卫要断言的正是「结算完成路径里不许有 allowNegative」。放在退款族最后一个
// 导出函数之后,它们才落进退款族自己的那一段。

/** 判定层的拒绝码 → 对方码表(§2.7 / §2.12 的 Possible Error code)。 */
function ehRefundReject(code: EhRefundRejectCode, message: string, roundEmpty: boolean): EhWalletError {
  // 401 与 501 对方分得开(整局不存在 vs 该局里没有这一笔),而判定层只回一个
  // `TXN_NOT_FOUND` —— 用「这一局在我方库里有没有行」把它劈成两档。
  // 这是**呈现层的映射**,不是第二套判定:钱怎么算仍然只有判定层说了算。
  const map: Record<EhRefundRejectCode, EhCode> = {
    BAD_PARAMETER: EhCode.BAD_PARAMETER,
    TXN_NOT_FOUND: roundEmpty ? EhCode.ROUND_NOT_FOUND : EhCode.TXN_NOT_EXIST,
    EXCEEDS_REMAINING: EhCode.BAD_PARAMETER,
    ALREADY_REVERSED: EhCode.BAD_PARAMETER,
    UNSUPPORTED: EhCode.UNSUPPORTED,
    NOT_CANCELLED: EhCode.BAD_PARAMETER,
    // 重新结算的局内零下注(T01 · 盘点 #2):对方码表 401 的意思是「这一局在我方这边不成立」——
    // 一笔注都没有的局正是如此;与作废拒收同一档,对方不会把它当成功、也不会当我方故障重投。
    NO_BET: EhCode.ROUND_NOT_FOUND,
  };
  return new EhWalletError(map[code], `refund_rejected_${code.toLowerCase()}: ${message}`);
}

/**
 * 每条腿落成哪一种 `ProviderTransaction.type`。
 *
 * **方向由 `type` 承担,金额恒为正**(schema 的既有不变量,别改成带符号的金额)。
 * 两个新值的理由:
 * - `WINBACK` = 收回已派出的彩金。**不能复用 `REFUND`** —— 全站消费方把 REFUND 当
 *   「这一注不算数了」从下注额里减(`promoSubscribers` 的整局重查就是 `Σ BET − Σ REFUND`),
 *   而收回派彩动的是**派彩侧**,记成 REFUND 会把下注额减没。
 * - `ADJUST` = 无前置交易的调整(对方 Type 8)。它既不是下注也不是派彩,
 *   不进任何营业额口径 —— 所有消费方都按字面值过滤 `BET`/`WIN`/`REFUND`,新值天然被排除。
 *
 * ⚠️ **已知口径缺口(本单范围外,已在 CHANGELOG 与 flows 写明)**:整局重查的
 * `winTotal` 目前是 `Σ WIN`,**没有减掉 `WINBACK`** —— 收回派彩之后若该局又被重新结算,
 * 推广返佣会按偏高的派彩额算,方向是**少发给推广人**(不是多发)。归 T13 逐笔勾对时收口。
 */
const EH_LEG_ROW_TYPE: Record<EhRefundLeg['kind'], string> = {
  refundBet: 'REFUND',
  clawbackWin: 'WINBACK',
  redeductBet: 'BET',
  restoreWin: 'WIN',
  payWin: 'WIN',
  adjust: 'ADJUST',
};

interface EhRoundScope { tenantId: string; userId: string; gameCode: string; roundRef: string }

interface EhRoundDbRow {
  id: string; txRef: string; type: string; amount: bigint;
  referenceTxRef: string | null; createdAt: Date;
}

/**
 * **锁住该局在我方库内的全部行,再投影成判定层要的形状。**
 *
 * 两件事必须在同一把锁里做(形状照 `cryptogame/wallet.ts` 的 `cgRollback`):
 * ① 锁原行 —— 并发两笔退款同时读到旧的「已冲抵合计」就会双退;
 * ② 求「已冲抵合计」—— 判定层不查库,`refundedCents` 只能由这里在锁内算出来喂进去。
 *
 * 锁**按 id 排序**:同一组行只要所有事务按同一顺序加锁,ABBA 死锁在结构上不可能发生
 * (与 `ledgerSpec.lockOrder` 同一条判据)。
 *
 * 「已冲抵」= 冲抵它的行(REFUND / WINBACK)减去把冲抵**反过来**的行(重开局写回的
 * BET / WIN)。少了后半句,一局被取消又重开之后,原行会永远显示「已退完」——
 * 表现是重开后的局再也取消不了(fail-closed),而第二次重开会凭空再扣一次(fail-open)。
 */
async function ehLockRound(
  tx: Prisma.TransactionClient, scope: EhRoundScope,
): Promise<{ db: EhRoundDbRow[]; rows: EhRoundRow[] }> {
  await tx.$queryRaw`
    SELECT id FROM "ProviderTransaction"
    WHERE "provider" = ${ELITEHUBZ_PROVIDER} AND "tenantId" = ${scope.tenantId}
      AND "userId" = ${scope.userId} AND "gameCode" = ${scope.gameCode} AND "roundRef" = ${scope.roundRef}
    ORDER BY id
    FOR UPDATE`;
  const db = await tx.providerTransaction.findMany({
    where: {
      provider: ELITEHUBZ_PROVIDER, tenantId: scope.tenantId, userId: scope.userId,
      gameCode: scope.gameCode, roundRef: scope.roundRef,
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, txRef: true, type: true, amount: true, referenceTxRef: true, createdAt: true },
  });

  // 冲抵投影只有一份(2026-09-15 T01 · K-01 抽出):入账入口判「对方取消过没有」用的是同一个函数 ——
  // 各算一遍的形态是「退款族认为本金已退完,入账那边认为还没退」。口径原文见 `providerRoundStateSpec`。
  const rows: EhRoundRow[] = projectRoundRows(db);
  return { db, rows };
}

/** 一次退款族回调的上下文。事务外准备好,事务内只用不查(与 cg 同口径)。 */
interface EhRefundCtx {
  /** `fundsHoldReason` 是挂保护态的判定输入(Adjust 正数会走无锚入账闸),不能少。 */
  user: { id: string; tenantId: string; fundsHoldReason: string | null };
  game: { code: string; ext: string };
  roundId: string;
  txId: string;
  txRef: string;
  scope: EhRoundScope;
  /** 冲副作用要用的两样准备(查目录/租户会抛错,绝不放进资金事务里)。
   *  ⚠️ 2026-09-08(T13)去掉了第三样 `planeKeys` —— 它只喂 `vipXpDelta` 的第四个参数,
   *  而经验已改按有效投注系数算。冲正这条路不记打码,所以不需要定价键。 */
  tenant: Awaited<ReturnType<typeof tenantById>>;
  dateKey: string;
  /**
   * 这一局那款游戏归哪一行场馆 —— 经验按**有效投注系数**退,而系数 2026-09-09 起
   * 按场馆行取价(T02)。**三态,别压成一个**:命中 `key` / 已解析归不到 `null` /
   * 查库失败 `undefined`(→ 100%,那是临时故障不是配置状态)。
   * 与本结构别的字段同理由**在事务外取好**:查目录抛错会打断一笔对方已认定的退款。
   */
  venueKey: string | null | undefined;
  /**
   * 已取值的负余额保护阈值(≤ 0,分),**事务外取好**(T22)。
   * 取值单源 `negativeBalanceThresholdFor`(租户覆盖 ?? 平台默认 ?? 代码默认)——
   * 这里再读一遍配置的形态是「后台改了一个数,无锚那道跟着变、欠款这道没变」。
   */
  negativeBalanceThresholdCents: bigint;
  /** 租户时区偏移(分钟)—— 注单号补号时的日期段按它切。**事务外取好**(`reportTzOf`,带缓存)。 */
  tzOffsetMin: number;
}

/**
 * 该局是哪一款游戏。
 *
 * 对方 `/refund` 的 `GameCode` 是**可选**的、`/reopenround` 干脆没有这个字段 ——
 * 而我方局号的唯一性范围是「游戏 + 局号」(`providerCapabilities` 的 `compositeRoundRef`),
 * 少了游戏码就圈不准是哪一局。缺席时从我方库内该局的行反查:
 * 反查不到 → 401(整局不存在);反查到**多款** → 拒,不猜。
 * 猜错的形态是把另一款游戏的注退掉,而两边账目各自看都是平的。
 */
async function ehResolveRoundGame(
  user: { id: string; tenantId: string }, body: Record<string, unknown>, roundId: string,
): Promise<{ code: string; ext: string }> {
  const raw = str(body.GameCode);
  if (raw) return { code: ehCode(raw), ext: raw };
  const codes = await prisma.providerTransaction.findMany({
    where: { provider: ELITEHUBZ_PROVIDER, tenantId: user.tenantId, userId: user.id, roundRef: roundId },
    select: { gameCode: true }, distinct: ['gameCode'],
  });
  const list = codes.map((c) => c.gameCode).filter((c): c is string => !!c);
  if (list.length === 0) throw new EhWalletError(EhCode.ROUND_NOT_FOUND, 'round_not_found');
  if (list.length > 1) {
    throw new EhWalletError(EhCode.BAD_PARAMETER, `round_ambiguous_without_gamecode(${list.length}_games)`);
  }
  return { code: list[0], ext: gameExtOf(ELITEHUBZ_PROVIDER, list[0]) };
}

/** 事务外的准备:身份、局、幂等锚、冲副作用要用的三样。 */
async function ehRefundCtx(
  body: Record<string, unknown>, type: number,
): Promise<EhRefundCtx> {
  const roundId = str(body.GameRoundId);
  const txId = str(body.TransactionId);
  if (!roundId || !txId) throw new EhWalletError(EhCode.BAD_PARAMETER, 'GameRoundId/TransactionId_missing');
  // 退款/重开不查冻结:钱的归属早已定了,冻结只拦新下注(与派彩同一条判据)。
  const user = await resolvePlayer(body.PlayerCode, { requireActive: false });
  const game = await ehResolveRoundGame(user, body, roundId);
  const tenant = await tenantById(user.tenantId);
  // 原注**归哪一天**(租户时区)。只用于判「这笔冲正是不是在日结之后才到」,
  // 精确定位计提行靠锚行自己存的 dateKey。取该局最早那一行,与 cg 取原 BET 行同口径。
  const first = await prisma.providerTransaction.findFirst({
    where: {
      provider: ELITEHUBZ_PROVIDER, tenantId: user.tenantId, userId: user.id,
      gameCode: game.code, roundRef: roundId,
    },
    orderBy: { createdAt: 'asc' }, select: { createdAt: true },
  });
  const dateKey = rebateDateKey(
    first?.createdAt ?? new Date(), tenant ? tenantTzOffsetMin(tenant) : DEFAULT_TZ_OFFSET_MIN,
  );
  // 场馆归属:**事务外 + best-effort**(与下注那条路同一条纪律)。三态见 `EhRefundCtx.venueKey`。
  let venueKey: string | null | undefined;
  try { venueKey = (await venueOfGame(user.tenantId, game.code, 'provider'))?.key ?? null; } catch { venueKey = undefined; }
  return {
    user, game, roundId, txId,
    txRef: ehTxRef(game.ext, roundId, txId, type),
    scope: { tenantId: user.tenantId, userId: user.id, gameCode: game.code, roundRef: roundId },
    tenant, dateKey, venueKey,
    // 注单号补号的日期段按租户时区切;与上面几样同一条理由,在事务外取好(带缓存)。
    tzOffsetMin: await reportTzOf(user.tenantId),
    // 库读放进资金事务里只会白白拉长持锁时间(与无锚入账那份准备同一条理由)。
    negativeBalanceThresholdCents: await negativeBalanceThresholdFor(tenant),
  };
}

/**
 * **记账 + 落锚**:一次回调 = 一张凭证(净变动)+ 每条腿一行 `ProviderTransaction`。
 *
 * 为什么腿要逐条落行:一次「取消整局」同时退本金**和**收回派彩,两条腿指向不同的原行,
 * 而「已冲抵合计」是按原行算的 —— 合成一行就再也分不出各冲了谁。
 * 第 0 条腿拿**规范锚**(幂等短路查的就是它),其余带 `#n` 后缀。
 *
 * 金额只有一个来源:`plan.deltaCents`(判定层算好的净变动)。
 */
async function ehApplyPlan(
  tx: Prisma.TransactionClient, ctx: EhRefundCtx, plan: EhRefundPlan,
  /** 无锚入账要往凭证里存的东西(归日键 + 对方给的理由)。其余子类型传 undefined。 */
  extraMeta?: Record<string, unknown>,
): Promise<{ entryId: string; start: bigint; after: bigint; negHeldNow: boolean }> {
  const delta = plan.deltaCents;
  const userAcc = await getOrCreateAccount(tx, { tenantId: ctx.user.tenantId, type: 'USER', currency: ACCOUNT_CURRENCY, userId: ctx.user.id });
  const houseAcc = await getOrCreateAccount(tx, { tenantId: ctx.user.tenantId, type: 'HOUSE', currency: ACCOUNT_CURRENCY });
  const start = (await tx.account.findUnique({ where: { id: userAcc.id } }))?.balance ?? 0n;
  // 净变动为 0 时**照样记一张零额凭证**:重复回调要回放「首次的 Start/End 快照」,
  // 而快照就存在凭证的 metadata 里 —— 不记的话那次回调没有快照可回放。
  const entry = await postJournal(tx, {
    tenantId: ctx.user.tenantId, type: 'ADJUSTMENT', reference: ctx.txRef,
    idempotencyKey: `wallet:${ELITEHUBZ_PROVIDER}:${ctx.txRef}`,
    // 收回派彩会把余额压成负 —— 那是我方被欠的债(对方 §2.7 明写 negative balance supported)。
    // 按**方向**给,不按子类型给:判定层在净变动为负时才置 true。
    allowNegative: plan.allowNegative,
    metadata: {
      provider: ELITEHUBZ_PROVIDER, kind: 'refund', game: ctx.game.code, roundRef: ctx.roundId,
      scope: plan.scope, legs: plan.legs.map((l) => `${l.kind}:${l.amountCents}:${l.refTxRef ?? '-'}`),
      startBalance: String(start), endBalance: String(start + delta),
      ...(extraMeta ?? {}),
    },
    postings: [
      { account: houseAcc, amount: -delta },
      { account: userAcc, amount: delta },
    ],
  });
  const legs = plan.legs.length > 0
    ? plan.legs
    // 一条腿都没有(例如 Resettle 派 0 且没有可收回的前一笔)也要落锚,否则重投会再跑一遍。
    : [{ refTxRef: null, amountCents: 0n, kind: 'adjust' as const }];
  await tx.providerTransaction.createMany({
    data: legs.map((leg, i) => ({
      provider: ELITEHUBZ_PROVIDER, tenantId: ctx.user.tenantId, userId: ctx.user.id,
      // **无锚入账那一腿落 `CREDIT`,不落 `ADJUST`**:两者的日累计要进同一个桶
      //(`/wallet` Credit · PromoWin 正数 · Adjust 正数是同一条通道的三个入口),
      // 分成两个字面值的话「今天已经无锚入了多少」会各算各的,闸实际被抬高一倍。
      // 判据取自判定层的 `needsUnanchoredGate`,**不在这里重判一次金额符号**。
      type: plan.needsUnanchoredGate && leg.kind === 'adjust' ? EH_UNANCHORED_ROW_TYPE : EH_LEG_ROW_TYPE[leg.kind],
      gameCode: ctx.game.code, roundRef: ctx.roundId,
      txRef: i === 0 ? ctx.txRef : `${ctx.txRef}#${i}`,
      amount: leg.amountCents, currency: ehCurrency(),
      journalEntryId: entry.id, referenceTxRef: leg.refTxRef,
      // refundsTxRef 恒 NULL:那一列挂着「每 BET 至多一笔 REFUND」的唯一约束(PP 语义),
      // 而这里一次回调可以有多条腿、同一注也可以被分多笔冲 —— 安全由上面锁内的 Σ 复检保证
      // (与 cryptogame 的多笔回滚同一条理由,见 schema 注释)。
    })),
  });
  // 注单号(D-124):退款族三个动词都从这里落账,所以补号也**只挂在这一处** ——
  // 挂在动词上的形态是「取消整局补了、Resettle 没补」,而两边代码单看都对。
  // 局内一笔下注都没有的调整(对方 Type 8 无锚入账)拿不到号:那不是注单。
  await ensureProviderRoundNo(tx, {
    provider: ELITEHUBZ_PROVIDER, tenantId: ctx.user.tenantId, userId: ctx.user.id,
    gameCode: ctx.game.code, roundRef: ctx.roundId, txRef: ctx.txRef,
  }, ctx.tzOffsetMin);
  const after = (await tx.account.findUnique({ where: { id: userAcc.id } }))?.balance ?? 0n;
  // ── 欠款信号:余额被压破阈值 → 挂 `negative_balance`(T22,**与这笔记账同一事务**)──
  //
  // **闸装在这一处,不装在三个动词里**:退款 / Resettle / reopenround 都经本函数落账,
  // 装在动词上的形态是「取消整局会挂、Resettle 不会」,而两边代码单看都对。
  //
  // 这里**只出信号,不出闸**:「禁下注 / 禁提现」账本早就挡死了(不变量:借记不得使
  // 余额转负),再造一道就是第二套判定,两套口径分叉之后「后台说冻着、账本说能扣」最难查。
  //
  // 与无锚那一档的先后**不影响结果**:纯层第 1 条让 `unanchored_credit` 单向盖过本档
  // (取严),而本档要求 `currentReason === null` 才进 —— 所以下面那个 `enterUnanchoredHold`
  // 拿的即使是事务外的旧快照,升级方向也仍然是对的。
  const negHeldNow = await enterNegativeBalanceHold(tx, {
    tenantId: ctx.user.tenantId, userId: ctx.user.id, balanceCents: after,
    negativeBalanceThresholdCents: ctx.negativeBalanceThresholdCents,
    source: EH_NEGATIVE_SOURCE, refKey: ehNegativeRefKey(ctx),
  });
  return { entryId: entry.id, start, after, negHeldNow };
}

/** 欠款信号的来源标签与业务单号 —— 告警要说得出「因为哪一笔」。两处共用,不各拼一次。 */
const EH_NEGATIVE_SOURCE = 'eh_refund';
function ehNegativeRefKey(ctx: EhRefundCtx): string {
  return `${ctx.game.ext}:${ctx.roundId}`;
}

/**
 * 事务**之后**的欠款留痕(风控标记 + 告警)。best-effort,失败只在 `risk.ts` 里写日志。
 *
 * 放事务外的理由与无锚那三件留痕相同:它不影响「钱扣没扣成」,而放进事务里会让
 * 一次告警发不出去连带把已经落定的退款整个回滚 —— 对方那边这笔已经成了,回滚就是分叉。
 */
function ehNoteNegativeBalance(ctx: EhRefundCtx, balanceCents: bigint): Promise<void> {
  return raiseNegativeBalanceFlag({
    tenantId: ctx.user.tenantId, userId: ctx.user.id, balanceCents,
    thresholdCents: ctx.negativeBalanceThresholdCents,
    source: EH_NEGATIVE_SOURCE, refKey: ehNegativeRefKey(ctx),
  });
}

/**
 * **「这一注不算数了」的四样副作用只经共用冲正件**(`reverseRoundEffects`)。
 *
 * 打码 / VIP 经验 / 返佣 / 返水四样**逐样表态**,缺一样编译不过 —— 此前三条路径各写三行,
 * 而返水那一样从来没写过:注被撤销了,基于它算出的返水照样躺在玩家的可领取里。
 *
 * 比例传**累计已退 / 原注额**(不是本次额):反转按「目标 = 推进额 × 比例,再减已冲正的
 * 那一段」算,这个口径才幂等。传本次额的话,400 + 600 两笔退完本金全退而打码残留 40%。
 * 本供应商的本金只会被**整笔**退(判定层的 `refundBet` 恒等于该行未退部分),
 * 所以这个合计比例对每一注都恰好是 1/1;写成合计是为了口径与 cg 一致、且将来支持部分退款时不用回来改。
 */
async function ehReverseForPlan(
  tx: Prisma.TransactionClient, ctx: EhRefundCtx, plan: EhRefundPlan, rows: readonly EhRoundRow[],
) {
  const betLegs = plan.legs.filter((l) => l.kind === 'refundBet');
  const byRef = new Map(rows.map((r) => [r.txRef, r]));
  let num = 0n; let den = 0n; let betCents = 0n;
  for (const leg of betLegs) {
    const row = leg.refTxRef ? byRef.get(leg.refTxRef) : undefined;
    if (!row) continue;
    num += row.refundedCents + leg.amountCents;
    den += row.amountCents;
    betCents += leg.amountCents;
  }
  const refKeys = betLegs.map((l) => `eh:${l.refTxRef}`);
  const noBet = '本次没有下注被撤销(只收回派彩 / 无锚调整)—— 打码、经验、返水都是下注产生的,注还在';
  // 这一局先前已被认定为和局退本(PRD 2026-10-11-live-push-void):打码 / 经验 / 实时返水当时已全额冲过,
  // **不许再冲一次**(VIP 经验是直接减,会减两遍);日结那边,取消写的 REFUND 行会被日结按原注那天减掉,
  // 所以认定记录里「还要额外扣」的金额同步减去这次退回的本金 —— 合计只扣一次。
  const roundKey = eventRoundRef(ELITEHUBZ_PROVIDER, ctx.game.ext, ctx.roundId);
  const pushVoid = betCents > 0n
    ? await tx.providerRoundPushVoid.findUnique({
      where: { tenantId_provider_userId_roundKey: { tenantId: ctx.user.tenantId, provider: ELITEHUBZ_PROVIDER, userId: ctx.user.id, roundKey } },
      select: { id: true, deductCents: true },
    })
    : null;
  if (pushVoid) {
    await tx.providerRoundPushVoid.update({
      where: { id: pushVoid.id },
      data: { deductCents: deductAfterRefund(pushVoid.deductCents, betCents) },
    });
  }
  const pushVoided = '这一局已按和局退本整局冲过(PRD 2026-10-11-live-push-void),再冲会冲两遍';
  const rev = await reverseRoundEffects(tx, {
    tenantId: ctx.user.tenantId, userId: ctx.user.id, reason: 'eh_refund',
    wagering: pushVoid ? { skip: pushVoided } : refKeys.length > 0 ? { refKeys, ratioNum: num, ratioDen: den } : { skip: noBet },
    // 经验按**被撤销的本金**重算回退(注没撤就没有经验要退)。
    vipXp: pushVoid
      ? { skip: pushVoided }
      : betCents > 0n
        ? { deltaCents: vipXpDelta(ctx.tenant, ctx.game.code, betCents, { venueKey: ctx.venueKey }) }
        : { skip: noBet },
    // 返佣:旧逐局佣金(2026-09-17 之前按整局净亏计提的存量行)按局整条冲回;新规则按天结算,
    // 之后不再有逐局计提、也不会重算(原「下一次结算投递按新净额重算」已随逐局计佣删除)。
    referral: {
      roundAnchors: [providerRoundAnchor(
        ELITEHUBZ_PROVIDER, eventRoundRef(ELITEHUBZ_PROVIDER, ctx.game.ext, ctx.roundId),
      )],
      // 新按天佣金:原注那一天已结过 → 不追回,只计数(返水被跳过时也照样判,不借用返水的 dateKey)。
      dateKey: ctx.dateKey,
    },
    // 返水锚与计提时逐字同源(`eh:{betTxRef}`),拼不一样 = 冲正找不到计提行。
    rebate: pushVoid
      ? { skip: pushVoided }
      : refKeys.length > 0
        ? { anchors: refKeys, dateKey: ctx.dateKey, ratioNum: num, ratioDen: den }
        : { skip: noBet },
  });
  return rev;
}

/** 退款族的统一响应(对方 §2.7 / §2.12 的 Response 表)。 */
function ehRefundValue(ctx: EhRefundCtx, out: { entryId: string; start: bigint; after: bigint }) {
  return {
    code: EhCode.OK,
    value: {
      GameRoundId: ctx.roundId, TransactionId: ctx.txId, ExternalTransactionId: out.entryId,
      ProcessAt: new Date().toISOString(),
      StartBalance: ehFromCents(out.start), EndBalance: ehFromCents(out.after), CurrentBalance: ehFromCents(out.after),
    },
  };
}

/**
 * 退款族三个动词共用的 catch。两件事:
 *
 * ① **撞唯一约束先查归属** —— 自己的重复 → 回放首次结果;他人的交易号 → 拒。
 *    绝不 `P2002` 之后直接 return 成功:那等于告诉对方「已退」,而事务整体回滚、一分没动。
 * ② **防穿透被触发时回业务码 301,不回 -1** —— 按设计这里走不到(净变动为负时判定层会开
 *    `allowNegative`),但一旦走到,`-1 internal_error` 对运营与对方都等于没有信息,
 *    还会把一次业务拒绝混进服务器错误率里(与「业务拒绝要抛 DomainError」同一条判据)。
 *    对方 §2.7 的退款码表里 301 是现成的。
 */
async function ehRefundCatch(ctx: EhRefundCtx, e: unknown): Promise<Awaited<ReturnType<typeof replayDuplicate>>> {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
    const own = await findOwnProviderTx(ELITEHUBZ_PROVIDER, ctx.user.tenantId, ctx.user.id, ctx.txRef);
    if (txRefConflictVerdict(own) === 'own') return replayDuplicate(ctx.user.tenantId, ctx.user.id, own!);
    throw new EhWalletError(EhCode.BAD_PARAMETER, 'txRef_conflict');
  }
  if (e instanceof InsufficientFundsError) {
    throw new EhWalletError(EhCode.INSUFFICIENT, 'insufficient_fund', {
      CurrentBalance: ehFromCents(await balanceCents(ctx.user.tenantId, ctx.user.id)),
    });
  }
  // 补号连撞(D-123):-1,对方重投 —— 这一笔整个没落账,重投时再发一次号。
  if (e instanceof RoundNoExhaustedError) throw new EhWalletError(EhCode.ERROR, 'round_no_exhausted');
  throw e;
}

// ═══════════════════════════════════════════════════════════════════════════════
// 退款族 · 区段结束
//
// ⚠️ **已知缺口(本单明写接受,不是漏了)**:重开局**不恢复**四样副作用 ——
// 取消那一步撤掉的打码 / VIP 经验 / 返水不会再加回来(返佣会随该局下次结算重算)。
// 方向是**少给玩家**(fail-closed),而共用冲正件只能撤、不能补。要补得先有一个
// 「按比例重新推进」的共用件,那是另一件事。已写进 CHANGELOG 与 flows。
// ═══════════════════════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════════════════════
// 无锚入账 · 区段开始(T07,PRD `2026-09-05-elitehubz-production-readiness.md` §3.2;
// 对方文档 §2.10 `/wallet`(15 Debit / 16 Credit)· §2.11 `/promowin`(Type 14,可正可负))
//
// ── 这条通道特别在哪 ────────────────────────────────────────────────────────
// 对方可以在**没有任何前置下注**的情况下直接改玩家余额。没有「注」可以对照,也就没有
// 任何东西能证明这笔钱该发 —— 对方系统出错或被人操纵时,它是最短的一条提款路。
//
// ── 四条硬口径 ──────────────────────────────────────────────────────────────
// ① **闸只管入账侧**。Debit(15)与 PromoWin 负数是**扣款**,走普通防穿透,余额不足回
//    301(对方错误码表给了这一档)—— 不是 500、不是 -1。
// ② **超阈照常入账**。拒收等于告诉对方「这笔没发成」,而对方那边已经记了账,两边金额
//    从此永久分叉。所以是**入账 + 冻住提现 + 人工放行**:钱进来了但提不走。
// ③ **判定一律调纯层**:超没超阈 `unanchoredCreditSpec` · 进不进保护态 `fundsHoldSpec` ·
//    算哪一天 `unanchoredCreditDay` · 阈值取值 `providerLimitsFor`(租户覆盖 ?? 平台默认)。
//    这一段**一条判定都不许写**,它只是接线。
// ④ **日累计按对方 `TransactionDate` 的 GMT+0 自然日**,与拉单 / 勾对同一把尺子
//    (`ehDateKeyUtc`)。自己算日界差 8 小时的表现是**金额侧完全正常、只有归属错**,
//    一句报错都没有 —— 那种错会让这道闸在每天首尾几小时形同虚设。
//
// ⚠️ 本段**不许出现 `allowNegative`**:入账侧不需要它,扣款侧正是要靠防穿透回 301。
// ═══════════════════════════════════════════════════════════════════════════════

/** 对方 §2.10 `/wallet` 的两个 Type。方向由 Type 表达,`Amount` 恒正。 */
const EH_WALLET_DEBIT = 15;
const EH_WALLET_CREDIT = 16;
/** 对方 §2.11 `/promowin` 的 Type。方向由 `Amount` 的符号表达。 */
const EH_PROMOWIN_TYPE = 14;

/**
 * 无锚**入账**落库的 `ProviderTransaction.type`。
 *
 * ⚠️ **新增字面值 = 要数消费方**(纪律 ③:改了写入点先列消费方)。数出来的结论:
 * · 按「玩家净得了多少」聚合的消费方**要认它**(净亏 = 押注 − 派彩,这笔钱是玩家净得的);
 * · 按「下注了多少 / 营业额」聚合的**不许认它** —— 它不是一笔注,不进打码、返水、VIP 经验、
 *   活跃玩家数、渠道营业额。那一类消费方全部按 `type: 'BET'` 过滤,天然排除,无需改动。
 * 逐处落点写在 `docs/flows.md` 与本轮回报里。
 *
 * **扣款侧不用这个值**,落 `ADJUST`(与退款族的负数调整同一个字面值:方向存不进行里,
 * 「金额恒为正」是 schema 的既有不变量)。
 */
const EH_UNANCHORED_ROW_TYPE = 'CREDIT';

/** 事务外准备好的几样:阈值、归日、要存进凭证的原文。事务内只用不查。 */
interface EhUnanchoredPrep {
  limits: ProviderLimits;
  day: string;
  meta: Record<string, unknown>;
  /** 对方给的理由(`Reason`),只进留痕与告警文案,不参与任何判定。 */
  reason: string | null;
}

interface EhUnanchoredGateOut {
  verdict: UnanchoredCreditVerdict;
  /** 判定用的当日累计,**含本笔**(告警要说得出「今天已经发到多少了」)。 */
  dayTotalCents: bigint;
}

/**
 * 对方随这笔钱一起给的**原文**,原样存进凭证 `metadata`。
 *
 * `ProviderTransaction` 上没有可放它们的列,而本单不碰 `prisma/` —— 所以落点是凭证。
 * **不硬塞、不丢弃**:硬塞进 `gameCode` 那类列会污染按游戏聚合的报表;丢弃则等于
 * 事后没有任何办法回答「对方那几十笔钱到底是什么名目」,而那正是人工放行时唯一要看的东西。
 *
 * 促销字段对方文档有**两种互斥形态**(平铺三字段 / `PromotionEvent` 数组,清单 4 在问),
 * 所以两种都收:哪一种真的会来由联调告诉我们,而不是现在猜一种、把另一种丢掉。
 */
function ehUnanchoredMeta(body: Record<string, unknown>, day: string | null): Record<string, unknown> {
  const meta: Record<string, unknown> = {
    providerTxDate: str(body.TransactionDate) || null,
  };
  // 归日键**只有入账侧才写**:它是日累计的取数依据,而日累计只管入账。
  // 扣款侧写一个空串的话,那一行会在将来某次口径变动里被当成「归日未知 → 保守计入」,
  // 把一笔扣款算进「今天已经发了多少」—— 方向恰好反了。
  if (day !== null) {
    meta.kind = 'unanchoredCredit';
    meta[UNANCHORED_DAY_META_KEY] = day;
  }
  const reason = str(body.Reason);
  if (reason) meta.reason = reason;
  for (const k of ['PromotionEventType', 'PromotionEventRefNo', 'PromotionEventName'] as const) {
    if (body[k] !== undefined && body[k] !== null && str(body[k]) !== '') meta[k] = body[k];
  }
  if (Array.isArray(body.PromotionEvent)) meta.PromotionEvent = body.PromotionEvent;
  return meta;
}

/** 事务外的准备:取阈值(租户覆盖 ?? 平台默认)、把对方交易时刻折成 GMT+0 日键、收原文。 */
async function ehPrepareUnanchored(
  tenant: Awaited<ReturnType<typeof tenantById>>, body: Record<string, unknown>,
): Promise<EhUnanchoredPrep> {
  const limits = await providerLimitsFor(tenant, ELITEHUBZ_PROVIDER);
  const when = resolveProviderTxDate(body.TransactionDate, Date.now());
  if (when.fallback) {
    // 静默回落是最坏形态:累计会挪到错的一天,而两边金额都对得上、谁也不会去查。
    console.log(
      `[elitehubz] 无锚入账的 TransactionDate 不可用(${when.fallback}),归日回落我方此刻 ${when.day}`
      + `;对方原值=${JSON.stringify(body.TransactionDate)} tx=${str(body.TransactionId)}`,
    );
  }
  const meta = ehUnanchoredMeta(body, when.day);
  if (when.fallback) meta.providerTxDateFallback = when.fallback;
  return { limits, day: when.day, meta, reason: str(body.Reason) || null };
}

/**
 * **阈值闸本体**(必须在资金事务内调,且排在记账之前)。
 *
 * 三步:玩家级 advisory 锁 → 锁内重算当日累计 → 喂纯层判定。
 * 锁不能省:两笔并发入账不锁的话会同时读到旧累计、双双判为未超阈,
 * 而「两笔各 $400、日上限 $500」正是这道闸唯一要挡的形态(形状照 `requestWithdrawal` 的日限额闸)。
 */
async function ehUnanchoredGate(
  tx: Prisma.TransactionClient,
  user: { id: string; tenantId: string },
  prep: EhUnanchoredPrep,
  amountCents: bigint,
): Promise<EhUnanchoredGateOut> {
  await lockUnanchoredPlayer(tx, ELITEHUBZ_PROVIDER, user.tenantId, user.id);
  const prior = await unanchoredDayTotalCents(tx, {
    provider: ELITEHUBZ_PROVIDER, tenantId: user.tenantId, userId: user.id,
    day: prep.day, rowType: EH_UNANCHORED_ROW_TYPE,
  });
  const verdict = evaluateUnanchoredCredit({
    amountCents,
    todayCreditedCents: prior,
    maxPerTxCents: prep.limits.unanchoredMaxPerTxCents,
    maxPerDayCents: prep.limits.unanchoredMaxPerDayCents,
  });
  return { verdict, dayTotalCents: prior + amountCents };
}

/** 事务之后的留痕(风控标记 · 审计 · 告警)。三条都是 best-effort,失败只写日志。 */
function ehNoteUnanchored(
  user: { id: string; tenantId: string }, txRef: string,
  prep: EhUnanchoredPrep, gate: EhUnanchoredGateOut, heldNow: boolean, amountCents: bigint,
): Promise<void> {
  return noteUnanchoredCredit(
    {
      provider: ELITEHUBZ_PROVIDER, tenantId: user.tenantId, userId: user.id,
      txRef, day: prep.day, amountCents, reason: prep.reason,
    },
    { verdict: gate.verdict, dayTotalCents: gate.dayTotalCents, heldNow },
  );
}

// ── wallet:对方直接改余额(§2.10;15 Debit / 16 Credit)──────────────────────
export async function ehWallet(body: Record<string, unknown>) {
  assertCurrency(body.Currency);
  const type = Number(body.Type);
  if (type !== EH_WALLET_DEBIT && type !== EH_WALLET_CREDIT) {
    throw new EhWalletError(EhCode.UNSUPPORTED, `wallet_type_${type}_not_supported`);
  }
  const { cents } = ehToCents(str(body.Amount));
  // 对方 §2.10:`/wallet` 的 `Amount` 恒正,方向由 `Type` 表达。带符号来 = 对方参数错。
  // **不猜它的意思**(比如把 Type=16 + 负数当扣款收下)—— 猜错就是把语义错记进账本,
  // 而账本自己是平的、没有任何东西会报错。
  if (cents <= 0n) throw new EhWalletError(EhCode.BAD_PARAMETER, 'Amount_must_be_positive');
  return ehUnanchoredCall(body, type, type === EH_WALLET_CREDIT ? cents : -cents);
}

// ── promowin:促销派奖(§2.11;Type 14,金额可正可负)────────────────────────
export async function ehPromoWin(body: Record<string, unknown>) {
  assertCurrency(body.Currency);
  const type = Number(body.Type);
  if (type !== EH_PROMOWIN_TYPE) {
    throw new EhWalletError(EhCode.UNSUPPORTED, `promowin_type_${type}_not_supported`);
  }
  const raw = str(body.Amount);
  if (raw === '') throw new EhWalletError(EhCode.BAD_PARAMETER, 'Amount_missing');
  const { cents } = ehToCents(raw);
  if (cents === 0n) throw new EhWalletError(EhCode.BAD_PARAMETER, 'Amount_must_be_non_zero');
  return ehUnanchoredCall(body, type, cents);
}

/**
 * 两个动词共用的本体。`signedCents` **正 = 入账、负 = 扣款**,方向在上面两个入口就定死了 ——
 * 这里不再从 `Type` 或 `Amount` 反推第二遍(两处推法漂开的表现是同一笔钱记反方向)。
 */
async function ehUnanchoredCall(
  body: Record<string, unknown>, type: number, signedCents: bigint,
) {
  const txId = str(body.TransactionId);
  if (!txId) throw new EhWalletError(EhCode.BAD_PARAMETER, 'TransactionId_missing');
  // 这两条通道**没有局**:`GameRoundId` / `GameCode` 可空(`/wallet` 是纯钱包动作)。
  // 缺席时锚里那两段为空串,而 `TransactionId + Type` 已经足够唯一。
  const roundId = str(body.GameRoundId);
  const gameExt = str(body.GameCode);
  // **不查冻结**:这是对方单方面的资金指令,不是玩家发起的新下注 —— 拿「玩家还能不能下注」
  // 的闸去拦它,只会让对方那边成了、我方没记(与派彩 / 退款族同一条判据)。
  const user = await resolvePlayer(body.PlayerCode, { requireActive: false });
  // **不查停用、不查上架**:同上,那两道闸管的是「能不能开新局」。
  const txRef = ehTxRef(gameExt, roundId, txId, type);

  const existing = await findOwnTx(user.tenantId, user.id, txRef);
  if (existing) return replayDuplicate(user.tenantId, user.id, existing);

  const isCredit = signedCents > 0n;
  const amountAbs = isCredit ? signedCents : -signedCents;
  const tenant = await tenantById(user.tenantId);
  // 入账侧才要阈值与归日;扣款侧走普通防穿透,一个闸都不过(口径 ①)。
  const prep = isCredit ? await ehPrepareUnanchored(tenant, body) : null;

  try {
    const out = await prisma.$transaction(async (tx) => {
      const gate = prep ? await ehUnanchoredGate(tx, user, prep, amountAbs) : null;
      const userAcc = await getOrCreateAccount(tx, { tenantId: user.tenantId, type: 'USER', currency: ACCOUNT_CURRENCY, userId: user.id });
      const houseAcc = await getOrCreateAccount(tx, { tenantId: user.tenantId, type: 'HOUSE', currency: ACCOUNT_CURRENCY });
      const start = (await tx.account.findUnique({ where: { id: userAcc.id } }))?.balance ?? 0n;
      const entry = await postJournal(tx, {
        tenantId: user.tenantId, type: 'ADJUSTMENT', reference: txRef,
        idempotencyKey: `wallet:${ELITEHUBZ_PROVIDER}:${txRef}`,
        metadata: {
          provider: ELITEHUBZ_PROVIDER, direction: isCredit ? 'credit' : 'debit',
          ...(gameExt ? { game: ehCode(gameExt) } : {}),
          ...(roundId ? { roundRef: roundId } : {}),
          startBalance: String(start), endBalance: String(start + signedCents),
          // 扣款侧也存原文(对方给的 Reason / 促销字段两边都有),只是不带归日 —— 日累计只管入账。
          ...(prep ? prep.meta : ehUnanchoredMeta(body, null)),
        },
        postings: [
          { account: houseAcc, amount: -signedCents },
          { account: userAcc, amount: signedCents },
        ],
      });
      await tx.providerTransaction.create({
        data: {
          provider: ELITEHUBZ_PROVIDER, tenantId: user.tenantId, userId: user.id,
          type: isCredit ? EH_UNANCHORED_ROW_TYPE : 'ADJUST',
          gameCode: gameExt ? ehCode(gameExt) : null, roundRef: roundId || null,
          txRef, amount: amountAbs, currency: ehCurrency(), journalEntryId: entry.id,
        },
      });
      // **这里不发注单号**(D-124):`/wallet` 与 `/promowin` 是对方单方面改余额,没有前置下注 ——
      // 它不是注单。给促销金也分个号的话,玩家会拿着一个促销金的号来问「我这一注怎么了」。
      // 带了 `GameRoundId` 的那些也不发:那一局**下注时**已经有号了,这一笔只是挂在它旁边的入账。
      const after = (await tx.account.findUnique({ where: { id: userAcc.id } }))?.balance ?? 0n;
      // 保护态与入账**同一事务**:分开写的话「钱进来了、但没冻住」会成为一种可达状态,
      // 而那正是这道闸唯一要拦的事。
      const heldNow = gate?.verdict.shouldHold && prep
        ? await enterUnanchoredHold(tx, {
          userId: user.id, balanceCents: after,
          negativeBalanceThresholdCents: prep.limits.negativeBalanceThresholdCents,
          currentReason: user.fundsHoldReason,
        })
        : false;
      return {
        gate, heldNow,
        value: {
          GameRoundId: roundId, TransactionId: txId, ExternalTransactionId: entry.id,
          ProcessAt: new Date().toISOString(),
          StartBalance: ehFromCents(start), EndBalance: ehFromCents(after), CurrentBalance: ehFromCents(after),
        },
      };
    });
    if (out.gate && prep) {
      await ehNoteUnanchored(user, txRef, prep, out.gate, out.heldNow, amountAbs);
    }
    return { code: EhCode.OK, value: out.value };
  } catch (e) {
    if (e instanceof InsufficientFundsError) {
      // 口径 ①:扣款扣不动 → **301**,对方码表现成的一档。回 -1 / 500 的话对方只知道
      // 「我方出错了」,会一直重试同一笔,而真原因(玩家没钱)对谁都不可见。
      throw new EhWalletError(EhCode.INSUFFICIENT, 'insufficient_fund', {
        CurrentBalance: ehFromCents(await balanceCents(user.tenantId, user.id)),
      });
    }
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      // 撞唯一约束**先查归属**:自己的重复 → 回放首次;他人的交易号 → 拒。
      // 无条件当成功 = 告诉对方「已入账」,而事务整体回滚、一分没进(资金规则红线)。
      const own = await findOwnProviderTx(ELITEHUBZ_PROVIDER, user.tenantId, user.id, txRef);
      if (txRefConflictVerdict(own) === 'own') return replayDuplicate(user.tenantId, user.id, own!);
      throw new EhWalletError(EhCode.BAD_PARAMETER, 'txRef_conflict');
    }
    throw e;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 无锚入账 · 区段结束
// ═══════════════════════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════════════════════
// 会话续期 · /refreshtoken(对方 §2.9)—— T10,PRD §3.5
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * 从这个玩家最近铸过的启动票里,认出他此刻在哪一款游戏里。
 *
 * `/refreshtoken` 只带 `PlayerCode` + `ProviderCode`(厂牌码),**不带 GameCode** ——
 * 而我方的票是绑游戏的(`/auth` 要拿 `gameCode` 判这一款在本站还上不上架)。
 * 所以游戏上下文只能从**他上一枚票**继承:那正是「他现在正在玩的那一局」。
 *
 * 两条口径:
 * ① **故意不筛「还没过期」** —— 票过期了才需要换,按有效期筛等于把唯一的正常场景筛掉;
 * ② `ProviderCode` 给了就**优先**取同厂牌的那一枚(玩家可能同时开着两个厅);
 *    对不上时回落最近一枚,而不是拒绝 —— 对方的厂牌码大小写 / 别名口径我方没有文档,
 *    按它硬拒的话,一个纯展示性的参数会变成「玩家被踢出游戏」的原因。
 */
async function ehLastLaunchToken(tenantId: string, userId: string, providerCode: string) {
  const rows = await prisma.providerGameToken.findMany({
    where: { provider: ELITEHUBZ_PROVIDER, tenantId, userId },
    orderBy: { createdAt: 'desc' },
    take: 20,
  });
  if (rows.length === 0) return null;
  const want = providerCode.trim().toUpperCase();
  if (want) {
    const same = rows.find((r) => (ehVendorOf(gameExtOf(ELITEHUBZ_PROVIDER, r.gameCode)) ?? '').toUpperCase() === want);
    if (same) return same;
  }
  return rows[0];
}

/**
 * **`/refreshtoken`:玩家在游戏里挂久了,对方来换一张新票**(对方 §2.9)。
 * 收 `PlayerCode` + `ProviderCode`,回 `SessionToken` + 当前余额。
 *
 * 拒掉的后果很具体:**玩家被踢出游戏**,而我方这边看起来一切正常(直到 T10 之前它一直回 906)。
 *
 * ── 四条口径,每条都有一条独立断言(E2E)────────────────────────────────────
 * ① **换新票绝不作废旧票。** 对方可能还拿着旧票在飞(它到期之前仍然合法),
 *    作废掉的形态是「换票成功、下一笔回调 203」—— 比不换更糟。这里只 `create`,
 *    全函数没有任何 `delete` / `update` 碰 `providerGameToken`(守卫钉住)。
 *    旧票按它自己的 `expiresAt` 自然过期。
 * ② **票期跟随玩家自己的会话**:`expiresAt = min(默认票期, 玩家会话到期)`。
 *    玩家登出 / 会话到期之后,游戏里那枚票还活着的话,对方仍能拿它认身份、继续扣钱 ——
 *    「退出登录」在三方厅里就成了一句空话。封顶算法单源 `providerTokenSpec`。
 * ③ **三种拒绝各回各的码,一条都不许落到 500**:玩家不存在 201 · 被停用 202 ·
 *    会话已失效 203(对方码表的 `Player Session Expired`)。500 会让对方一直重试同一笔,
 *    而真原因对谁都不可见 —— 与 `/wallet` 扣款回 301 同一条判据。
 * ④ **换票不动钱,所以资金保护态的玩家照常换票。** 拦他的是下注那一步(T08 在 `ehDeduct`
 *    里的那道闸)。在这里再加一道的形态是「两套判定迟早分叉」,而分叉的那一半没有任何报错;
 *    而且换不到票 = 被踢出游戏,他连看一眼自己那局都做不到,却仍然一分钱都动不了。
 *    **本函数因此一个字都不读 `fundsHoldReason`**(守卫钉住)。
 */
export async function ehRefreshToken(body: Record<string, unknown>) {
  assertCurrency(body.Currency);
  // 201 / 202 由 `resolvePlayer` 抛(口径 ③)。
  const user = await resolvePlayer(body.PlayerCode, { requireActive: true });

  // 口径 ②:玩家自己那条**还有效的**浏览器会话里最晚的那个到期时刻。
  // 作用域写在查询点上:`Session` 表没有 tenantId 列,身份由上面刚解析出来的 `user.id` 定,
  // **不信 body 里的任何东西**(隔离规则:tenantId 只信会话或 Host)。
  const session = await prisma.session.findFirst({
    where: { userId: user.id, expiresAt: { gt: new Date() } },
    orderBy: { expiresAt: 'desc' },
    select: { expiresAt: true },
  });
  if (!session) {
    // 口径 ③:**203,不是 500**。玩家已登出 / 会话过期 —— 对方码表里正好有这一档,
    // 它的语义(重新登录)恰好就是玩家该做的事。
    throw new EhWalletError(EhCode.SESSION_EXPIRED, 'player_session_expired');
  }

  const last = await ehLastLaunchToken(user.tenantId, user.id, str(body.ProviderCode));
  if (!last) {
    // 这个玩家从来没在 EliteHubz 开过局 —— 没有可续的会话。同样归 203:
    // 「没有会话」与「会话过期」对对方而言是同一件事(重新走一次 /start)。
    throw new EhWalletError(EhCode.SESSION_EXPIRED, 'no_game_session_to_refresh');
  }

  // 口径 ①:**只 create,不碰旧票**。`mintLaunchToken` 是全站唯一铸票入口。
  const token = await mintLaunchToken({
    provider: ELITEHUBZ_PROVIDER,
    tenantId: user.tenantId,
    userId: user.id,
    gameCode: last.gameCode,
    currency: last.currency,
    tokenBytes: 10, // 对方 AuthToken 上限 20 位字母数字 —— 10 字节 hex 恰 20 位
    notAfter: session.expiresAt, // 口径 ②
  });

  return {
    code: EhCode.OK,
    value: {
      PlayerCode: user.id,
      SessionToken: token,
      Currency: ehCurrency(),
      Balance: ehFromCents(await balanceCents(user.tenantId, user.id)),
    },
  };
}
