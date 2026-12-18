import 'server-only';
import { DomainError } from '@/lib/domainError';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { getOrCreateAccount, postJournal, InsufficientFundsError } from '@/lib/ledger';
import { recordLowBalance } from '@/lib/lowBalanceSignal';
import { fundsHoldOf } from '@/lib/fundsHold';
import { recordWagering } from '@/lib/bonus';
import { venueOfGame } from '@/lib/venues';
import { liveWagerConfig } from '@/lib/gamePlane';
import { evaluateBetRisk, evaluateBigWin, raiseBonusLeakFlag } from '@/lib/risk';
import { noteRiskEvalFailure } from '@/lib/riskEvalSignal';
import { assertUserActive, BetGateError } from '@/lib/betGate';
import { tenantById, tenantSuspendedFresh, tenantTzOffsetMin, DEFAULT_TZ_OFFSET_MIN } from '@/lib/tenant';
import { vipXpDelta, addVipXpInTx, materializeVipLevel } from '@/lib/vipXp';
import { isGameAvailable } from '@/lib/games';
import { loadGameLimits, overBetLimit } from '@/lib/gameLimits';
import { getProviderGame, cgCode } from '@/lib/providerGames';
import { AnalyticsEvents } from '@/lib/analyticsEvents';
import { emitProviderRoundSettled } from '@/lib/providerRoundSettled';
import { toMinorUnits, fromMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { CRYPTOGAME_PROVIDER } from './signing';
import { providerConfigValue } from '@/lib/providerIntegration';
import { findOwnProviderTx, txRefConflictVerdict } from '@/lib/walletConflict';
import { providerRoundAnchor, eventRoundRef, gameExtOf } from '@/lib/providerCapabilities';
import { reverseRoundEffects, noteReversalAnomaly } from '@/lib/roundReversal';
import { refuseIfRoundVoided } from '@/lib/providerRoundVoid';
import { rebateDateKey } from '@/lib/rebate';
import { ensureProviderRoundNoForBet, ensureProviderRoundNo, RoundNoExhaustedError } from '@/lib/roundNo';
import { reportTzOf } from '@/lib/reportTz';

// cryptogame 无缝钱包核心(对方手册 §5)。与 PP 的三个结构性差异:
//  ① 回调带 **playerId** 而非 token(仅 authenticate 用 token 换身份)——
//     playerId = 我方 userId(全局唯一 cuid),租户从 user 行反查;这正是「聚合网关按
//     玩家路由」在中心化形态下的实现。隔离:资金操作恒带 (tenantId, userId) 双作用域。
//  ② **1 笔合计 BET : N 笔 WIN**,WIN/ROLLBACK 以 referenceTransactionId 回指原 BET
//     (落 ProviderTransaction.referenceTxRef;refundsTxRef 恒 NULL,见 schema 注释)。
//  ③ **回滚超集**(PRD §3.3,Q2 未答按超集):部分金额 + 同一 BET 多笔,事务内锁 BET 行
//     复检 Σ(rollback) ≤ bet.amount —— 答复只会收紧,超集实现不用重写。
//
// 金额:字符串、我方账本 USD 分。**按数值等价解析**(对方 v1.0 §3 明写「最多 8 位小数、
// 勾对按数值比较勿按字符串相等」):`84.00000000` == `84.00` 收;分位之后有非零数字则
// **拒(1008)而不是截断** —— 截断会让双方账本差出一个尾数,对账永远对不平。见 cgToCents。

// 错误码(对方 v1.0 §6 定版码表)。**1002 / 1010 / 1011 的玩家处置方式相反,严禁混用**:
//   · 1002 玩家不存在 → 游戏端**报错退出**(re-launch 无效,不可恢复);
//   · 1010 会话/令牌失效 → **引导回平台重新打开游戏**(可恢复);
//   · 1011 账户冻结 → **终止会话并提示联系客服**(不当作余额不足或玩家不存在)。
// 旧实现把令牌过期与账户冻结一律映射成 1002,玩家会被直接踢出且看到错误文案(v1.0 §3.2
// 拆码后已有专码,2026-07-28 对齐)。
export const CgError = {
  OK: 0,
  INSUFFICIENT: 1001,
  PLAYER_INVALID: 1002,
  TXN_NOT_FOUND: 1006,
  GAME_NOT_OPEN: 1007,
  BAD_PARAMS: 1008,
  IP_FORBIDDEN: 1009,
  SESSION_INVALID: 1010,
  ACCOUNT_FROZEN: 1011,
  BUSY: 5000,
} as const;

export class CgWalletError extends DomainError {
  constructor(public code: number, message: string) {
    super(message);
  }
}

/** 结算币种:后台**选填**项,声明默认值 USD(`PROVIDER_FIELDS` 的 hint 原文「默认 USD」)。
 *  这不是凭据兜底 —— 兜底是「取不到就用别的凭据」;这里是一个选填项的默认档,与「配没配」无关。 */
export function cgCurrency(): string {
  const v = providerConfigValue(CRYPTOGAME_PROVIDER, 'currency');
  return v === '' ? ACCOUNT_CURRENCY : v;
}

/** 金额字符串 → 分。**按数值等价解析,不按字符串长度**(对方 v1.0 §3:接口按账本精度
 *  原样输出、最多 8 位小数,如 `10.00000000`,并明写「勾对请按数值比较,勿按字符串相等」)。
 *
 *  口径:
 *   · 最多 8 位小数(超过 8 位 = 不符对方声明的账本精度,拒);
 *   · 分位之后的小数**必须全为 0** —— `84.00000000` 收(数值 = 84.00),
 *     `84.00500000` 拒(1008)。**绝不截断**:截断会让双方账本差出一个尾数,
 *     对账永远对不平且金额小到极难查;宁可当场拒,让口径分歧在联调期就炸出来。
 *  (旧实现按字符串限死 ≤2 位小数,对方发 `84.00000000` 会**每一笔派彩都被拒**。) */
function cgToCents(amount: unknown): bigint {
  const v = String(amount ?? '').trim();
  const m = /^(\d+)(?:\.(\d{1,8}))?$/.exec(v);
  if (!m) throw new CgWalletError(CgError.BAD_PARAMS, 'amount_invalid');
  const frac = m[2] ?? '';
  // 分位(前 2 位)之后若还有非零数字 → 超出我方账本精度,拒而不截。
  if (frac.length > 2 && /[1-9]/.test(frac.slice(2))) {
    throw new CgWalletError(CgError.BAD_PARAMS, 'amount_precision_unsupported');
  }
  const cents = toMinorUnits(`${m[1]}.${frac.slice(0, 2).padEnd(2, '0')}`, ACCOUNT_CURRENCY);
  if (cents <= 0n) throw new CgWalletError(CgError.BAD_PARAMS, 'amount_invalid');
  return cents;
}

function centsToCg(cents: bigint): string {
  return fromMinorUnits(cents, ACCOUNT_CURRENCY);
}

/** `/bet.roundSettleTime`(UTC ms)→ Date。**缺失/非法一律落 null,绝不因此拒注** ——
 *  它只影响商业结算的归日(可由对账流水的 settleDate 事后补),而拒注会让玩家直接玩不了。
 *  fail 向"少一个便利字段",不向"挡住资金主链路"。 */
function cgRoundSettleTime(v: unknown): Date | null {
  const ms = typeof v === 'number' ? v : Number(String(v ?? ''));
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d;
}

async function balanceCents(tenantId: string, userId: string): Promise<bigint> {
  const acc = await prisma.account.findFirst({ where: { tenantId, userId, type: 'USER', currency: ACCOUNT_CURRENCY } });
  return acc?.balance ?? 0n;
}

function assertCurrency(currency: unknown) {
  if (currency !== undefined && currency !== null && String(currency) !== cgCurrency()) {
    throw new CgWalletError(CgError.BAD_PARAMS, 'currency_mismatch');
  }
}

/** playerId → user(含租户)。**冻结/停用回 1011,查无此人才回 1002** —— 两者玩家处置
 *  方式相反(1011 提示联系客服,1002 报错退出);对方 v1.0 §3.2 拆出专码后已对齐。 */
async function resolvePlayer(playerId: unknown, opts: { requireActive: boolean }) {
  const id = String(playerId ?? '');
  if (!id) throw new CgWalletError(CgError.BAD_PARAMS, 'playerId_missing');
  const user = await prisma.user.findUnique({ where: { id } });
  if (!user) throw new CgWalletError(CgError.PLAYER_INVALID, 'player_not_found');
  if (opts.requireActive && user.status !== 'ACTIVE') throw new CgWalletError(CgError.ACCOUNT_FROZEN, 'account_frozen');
  return user;
}

/**
 * 「玩家必须是正常状态」—— **只许排在幂等短路之后**(2026-09-15,战役「三方游戏修复」T01 · 盘点 #5)。
 *
 * 此前这一条藏在 `resolvePlayer(…, { requireActive: true })` 里、排在幂等短路之前:首次扣款成功但响应丢了,
 * 期间运营封了这个号,对方重投拿到 1011 判这注失败,而我方已扣钱 —— 两边永久分叉(要靠孤儿自愈,且要开关)。
 * 码与 `resolvePlayer` 原来那一档相同(1011),新下注的处置不变;事务内 `assertUserActive` 复检不动。
 */
function cgAssertActive(user: { status: string }): void {
  if (user.status !== 'ACTIVE') throw new CgWalletError(CgError.ACCOUNT_FROZEN, 'account_frozen');
}

/**
 * 作废后的派彩被拒时回对方哪个码(2026-09-15 T01 · 盘点 #3;检查本体在两家共用件 `@/lib/providerRoundVoid`)。
 *
 * 回 **1006 交易不存在**,照 EliteHubz 那条(401「这一局在我方这边不成立」)的语义选:
 * · 对方码表里它是「原交易在我方查无此单」—— 作废之后这一局的下注在我方确实已经不成立;
 * · 对方书面口径(`docs/prd/correspondence/2026-07-27-cryptogame-provider-reply-r3.md` Q22)
 *   「非 0 / 非 1005 / 非 5000 为终态」:它**不会**被当成功,也**不会**进重试链路。
 * **别改成 5000**(对方会一直重投,结论永远一样)· **别改成 1008**(参数错,排障方向会指向对方的报文)。
 */
function cgVoidedRoundError(verb: string, voidedAt: Date): CgWalletError {
  return new CgWalletError(
    CgError.TXN_NOT_FOUND,
    `round_voided: 这一局已于 ${voidedAt.toISOString()} 被我方人工作废、本金已退还玩家,不再受理入账(${verb})`,
  );
}

/**
 * 对方 gameCode → 我方平台码。**纯串处理:不查库、不带任何业务闸。**
 *
 * 只会因「参数缺席」而拒 —— 那是请求本身残缺,重投多少次都一样,永远不会把一笔
 * **已受理**的交易变成失败。「幂等短路之前只许参数校验与身份解析」(task-16)。
 */
function parseGameCode(externalCode: unknown): { code: string; ext: string } {
  const ext = String(externalCode ?? '');
  if (!ext) throw new CgWalletError(CgError.BAD_PARAMS, 'gameCode_missing');
  return { code: cgCode(ext), ext };
}

/**
 * 「这款现在还能不能开**新局**」—— 平台停用闸(`ProviderGame.enabled`,后台一键)。
 * 顺带回目录行(分类喂 gameGroupKey 的 providerCategory,别让快开被兜底成老虎机)。
 *
 * 两条硬口径(task-16 / 盘点 #3,🔴 资金):
 * ① **只许下注侧调用** —— 派彩路径一次都不许调:钱是玩家赢的,与「这款还上不上架」
 *    无关(与「派彩不查冻结」同一条判据)。拦住派彩 = 玩家赢的钱进不来、对方重试或
 *    标坏账,**而我方账目看起来完全正常**。
 * ② **只许排在幂等短路之后** —— 否则运营中途停用时,已受理的注重投会突然报错,
 *    而对方那边这注早已成局,两边永久分叉。
 */
async function assertGameOpen(code: string) {
  const game = await getProviderGame(code);
  if (!game || !game.enabled || game.provider !== CRYPTOGAME_PROVIDER) {
    throw new CgWalletError(CgError.GAME_NOT_OPEN, 'game_not_open');
  }
  return game;
}

/** 本租户本玩家自己的交易(findOwnTx 模式:跨租户 txRef 碰撞也绝不回显他人交易)。 */
function findOwnTx(tenantId: string, userId: string, txRef: string) {
  return prisma.providerTransaction.findFirst({
    where: { provider: CRYPTOGAME_PROVIDER, tenantId, userId, txRef },
  });
}

// ── authenticate:token 换身份 ────────────────────────────────────────────────
export async function cgAuthenticate(body: Record<string, unknown>) {
  assertCurrency(body.currency);
  // 令牌类问题一律 1010(可恢复 → 游戏端引导重新 launch),**不是 1002**(1002 会让玩家
  // 被报错退出,而令牌过期只需重进游戏)。真正的「查无此人」才 1002。
  const token = String(body.token ?? '');
  if (!token) throw new CgWalletError(CgError.SESSION_INVALID, 'token_missing');
  const row = await prisma.providerGameToken.findUnique({ where: { token } });
  if (!row || row.provider !== CRYPTOGAME_PROVIDER) throw new CgWalletError(CgError.SESSION_INVALID, 'token_invalid');
  if (row.expiresAt < new Date()) throw new CgWalletError(CgError.SESSION_INVALID, 'token_expired');
  const user = await prisma.user.findUnique({ where: { id: row.userId } });
  if (!user) throw new CgWalletError(CgError.PLAYER_INVALID, 'player_not_found');
  // 冻结/停用 → 1011(提示联系客服),与「玩家不存在」处置方式相反。
  if (user.status !== 'ACTIVE') throw new CgWalletError(CgError.ACCOUNT_FROZEN, 'account_frozen');
  // 纵深:token 只对铸造它的租户有效(用户被改挂租户 → 拒绝,绝不碰新租户账本)。
  if (user.tenantId !== row.tenantId) throw new CgWalletError(CgError.SESSION_INVALID, 'token_tenant_mismatch');
  if (!(await isGameAvailable(row.tenantId, row.gameCode))) throw new CgWalletError(CgError.GAME_NOT_OPEN, 'game_not_open');
  const cash = await balanceCents(row.tenantId, row.userId);
  return {
    playerId: user.id,
    currency: cgCurrency(),
    balance: centsToCg(cash),
    nickname: user.username,
  };
}

// ── bet:扣款(同步,3s 预算 —— 事务内只做必要写入)─────────────────────────
export async function cgBet(body: Record<string, unknown>) {
  const txRef = String(body.transactionId ?? '');
  const roundId = String(body.roundId ?? '');
  if (!txRef || !roundId) throw new CgWalletError(CgError.BAD_PARAMS, 'transactionId/roundId_missing');
  // 只解析身份(1002 查无此人);「是不是正常状态」挪到幂等短路之后判(盘点 #5,见 `cgAssertActive`)。
  const user = await resolvePlayer(body.playerId, { requireActive: false });
  const amount = cgToCents(body.amount);

  const existing = await findOwnTx(user.tenantId, user.id, txRef);
  if (existing) {
    // 幂等:返回首次结果(code 0)。Q3 我方立场 —— 不回 1005。
    return { balance: centsToCg(await balanceCents(user.tenantId, user.id)), transactionId: txRef };
  }

  // 结算币种 + 玩家状态,**两道都在幂等短路之后**(2026-09-15 T01 · 盘点 #5):
  // 改了结算币种 / 运营中途封号时,已受理的注重投仍返回首次结果,不与对方分叉;新下注照拒。
  assertCurrency(body.currency);
  cgAssertActive(user);

  // 平台停用闸 + 租户上架闸,**两道都在幂等短路之后**(task-16,与单笔上限同一口径)。
  const game = parseGameCode(body.gameCode);
  const row = await assertGameOpen(game.code);
  if (!(await isGameAvailable(user.tenantId, game.code))) throw new CgWalletError(CgError.GAME_NOT_OPEN, 'game_not_shelved');

  // 单笔投注上限(2026-07-27):游戏方明确 pilot 阶段服务端不强制限额、由平台侧风控处理,
  // 所以这道闸只能长在我们这边。**必须在幂等短路之后**:运营中途调低上限时,
  // 一笔已经受理过的注在重投时仍要返回首次结果,而不是突然开始报错。
  //
  // 口径:对方「一次提交多项 = 1 笔合计 BET」,我们能看见的就是这个合计值,
  // 所以三方这里拦的是**单次提交的合计金额**(自研游戏那边一注就是一注)。
  const { maxBetCents } = await loadGameLimits(user.tenantId);
  if (overBetLimit(amount, maxBetCents)) {
    // 对方码表(v1.0 §6 定版)**没有「超限」专码**,1011 已被「账户冻结」占用 ——
    // 维持 1008:参数非法且**不可重试**,语义最贴近(同一笔超限的注重投永远该失败),
    // 且不会像 1002/1011 那样把玩家踢出会话或误导他去找客服。**别再改成 1011。**
    throw new CgWalletError(CgError.BAD_PARAMS, `bet_exceeds_limit:${fromMinorUnits(maxBetCents, ACCOUNT_CURRENCY)}`);
  }

  const tenant = await tenantById(user.tenantId);
  // 租户停用闸(批五方案 B):停用只关下注。放在幂等短路**之后**(与上限闸同一
  // 口径):已受理的注重投仍回首次结果,否则我方报错而对方已成局,两边永久分叉。
  // 错误码同超限用 1008(参数类、不可重试)—— 对方码表没有"站点停运"专码。
  if (await tenantSuspendedFresh(user.tenantId)) throw new CgWalletError(CgError.BAD_PARAMS, 'tenant_suspended');

  // 资金保护态(T08,PRD §3.3):挂着保护态的玩家**不许再下注**。判定单源 `fundsHoldSpec`,
  // 取数单源 `fundsHold.fundsHoldOf` —— 这里一条判定都不写。
  //
  // 码用 **1011 账户冻结**:对方 v1.0 §6 对这一档的处置正是「终止会话并提示联系客服」,
  // 与本状态要玩家做的事完全一致。**别改成 1001**(余额不足)—— 那会让玩家去充值,
  // 而充值解不开这种冻结;也别改成 1002(玩家不存在,不可恢复)。
  // 同理**绝不顺手落低余额信号**:它会让我方页面退全屏 + 弹充值,方向正好是错的。
  // 位置与上限闸、停用闸同一口径:**幂等短路之后** —— 已受理的注重投仍回首次结果。
  if (await fundsHoldOf(prisma, user.id)) {
    throw new CgWalletError(CgError.ACCOUNT_FROZEN, 'player_funds_hold');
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

  try {
    const result = await prisma.$transaction(async (tx) => {
      // 冻结在请求中途落地也要拦住:事务内复检(与 PP/自研同一道闸)。
      await assertUserActive(tx, user.id);
      const userAcc = await getOrCreateAccount(tx, { tenantId: user.tenantId, type: 'USER', currency: ACCOUNT_CURRENCY, userId: user.id });
      const houseAcc = await getOrCreateAccount(tx, { tenantId: user.tenantId, type: 'HOUSE', currency: ACCOUNT_CURRENCY });
      const entry = await postJournal(tx, {
        tenantId: user.tenantId, type: 'BET', reference: txRef,
        // 锚 = 供应商的交易号,正是 `(provider, txRef)` 那条跨玩家唯一约束的锚。
        idempotencyKey: `wallet:${CRYPTOGAME_PROVIDER}:${txRef}`,
        metadata: { provider: CRYPTOGAME_PROVIDER, game: game.code, roundRef: roundId },
        postings: [
          { account: userAcc, amount: -amount },
          { account: houseAcc, amount },
        ],
      });
      const betRow = await tx.providerTransaction.create({
        data: {
          provider: CRYPTOGAME_PROVIDER, tenantId: user.tenantId, userId: user.id, type: 'BET',
          gameCode: game.code, roundRef: roundId, txRef, amount, currency: cgCurrency(),
          journalEntryId: entry.id,
          // **归日基准**(v1.0 §10 口径 A):落下注时对方给的"该局预定结算时刻"。
          // 存下来商业结算才能按对方同一个值归日;不存就只能事后回填对方 settleDate。
          roundSettleTime: cgRoundSettleTime(body.roundSettleTime),
        },
      });
      // 注单号(D-102 / D-124):下注那一刻发,锚从刚落库的 BET 行算。排在幂等短路之后 ——
      // 重投走上面的 `existing` 原样返回,根本到不了这里。发不出号就整笔回滚、回 BUSY(D-123)。
      await ensureProviderRoundNoForBet(tx, betRow, tz);
      // bet.placed 与扣款同事务(#164 契约);provider 字段让订阅者选 `cg:` 锚前缀。
      await AnalyticsEvents.betPlaced(tx, {
        tenantId: user.tenantId, userId: user.id, game: game.code,
        txRef, roundRef: roundId, betCents: amount, currency: ACCOUNT_CURRENCY, provider: CRYPTOGAME_PROVIDER,
      });
      await recordWagering(tx, { tenantId: user.tenantId, userId: user.id, amountCents: amount, refKey: `cg:${txRef}`, gameCode: game.code, venueKey, wagerConfig });
      await addVipXpInTx(tx, user.id, xpDelta);
      const after = await tx.account.findUnique({ where: { id: userAcc.id } });
      return { balance: centsToCg(after?.balance ?? 0n), transactionId: txRef };
    });
    // 事务外 best-effort:风控信号 + VIP 等级物化(绝不反噬 3s 预算内的响应)。
    try { if (tenant) await evaluateBetRisk({ tenant, userId: user.id, currency: ACCOUNT_CURRENCY, betAmount: amount }); } catch (e) { await noteRiskEvalFailure('bet', user.tenantId, e); }
    try { if (tenant) await materializeVipLevel(tenant, user.id); } catch { /* ignore */ }
    return result;
  } catch (e) {
    if (e instanceof InsufficientFundsError) {
      // 余额不足的信号(task-02):玩家页面据此退全屏 + 弹充值。best-effort、不动账、在幂等短路之后。
      await recordLowBalance({ tenantId: user.tenantId, userId: user.id, provider: CRYPTOGAME_PROVIDER });
      throw new CgWalletError(CgError.INSUFFICIENT, 'insufficient_balance');
    }
    // 冻结在请求中途落地(事务内 assertUserActive 拦下)→ 1011,与 resolvePlayer 同码。
    if (e instanceof BetGateError) throw new CgWalletError(CgError.ACCOUNT_FROZEN, 'account_frozen');
    // 发号连撞(D-123):我方内部错误那一档(5000)—— 撞号纯随机,对方重投一次几乎一定成功;
    // 回「拒绝」类码(参数错 / 超限)反而给玩家一个误导性的失败原因。整笔已回滚,一分没扣。
    if (e instanceof RoundNoExhaustedError) throw new CgWalletError(CgError.BUSY, 'round_no_exhausted');
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      // (provider, txRef) 撞了唯一约束,分两种:**自己的重复**(幂等竞态落败)→ 当成功;
      // **别的玩家已用过这个 txRef** → 绝不能装成功 —— 事务已整体回滚、一分没扣,
      // 回"成功"会让对方以为扣款成立,玩家等于免费下注。对方契约保证 transactionId
      // 全局唯一,撞到这里只可能是对方缺陷/恶意,回 1008 让它在联调期就炸出来。
      const own = await findOwnProviderTx(CRYPTOGAME_PROVIDER, user.tenantId, user.id, txRef);
      if (txRefConflictVerdict(own) === 'own') return { balance: centsToCg(await balanceCents(user.tenantId, user.id)), transactionId: txRef };
      throw new CgWalletError(CgError.BAD_PARAMS, 'txRef_conflict');
    }
    throw e;
  }
}

// ── win:派彩(异步;1 BET : N WIN,每笔独立 txRef 回指原 BET)────────────────
export async function cgWin(body: Record<string, unknown>) {
  assertCurrency(body.currency);
  const txRef = String(body.transactionId ?? '');
  const refBet = String(body.referenceTransactionId ?? '');
  const roundId = String(body.roundId ?? '');
  if (!txRef || !refBet) throw new CgWalletError(CgError.BAD_PARAMS, 'transactionId/reference_missing');
  // 派彩不查冻结:钱是玩家赢的,冻结只拦新下注(与 PP 口径一致)。
  const user = await resolvePlayer(body.playerId, { requireActive: false });
  const amount = cgToCents(body.amount);
  // 派彩**不查停用**:钱是玩家赢的,平台停用只该拦新局(task-16 / 盘点 #3)。
  // 只解析平台码,不碰目录 —— 与 PP 的 `walletWin` 同形。
  const game = parseGameCode(body.gameCode);

  const existing = await findOwnTx(user.tenantId, user.id, txRef);
  if (existing) {
    return { balance: centsToCg(await balanceCents(user.tenantId, user.id)), transactionId: txRef };
  }

  // 作废过就拒(2026-09-15 T01 · 盘点 #3)。作废接口不按供应商收窄,cryptogame 的长局同样能被人工作废 ——
  // 此前这里不查,作废退了本金之后对方再补发派彩照付,就是一笔双付。**排在幂等短路之后**:
  // 作废前已受理的那一笔派彩重投仍回首次结果。
  // 局键与作废写侧同源:作废按**下注行**的 `(gameCode, roundRef, txRef)` 算键。派彩没带 roundId 时
  // 回落原注那一行的局号 —— 否则键里的局号段对不上,这道检查会静默恒为「没作废」。
  const voidRoundRef = roundId || (await findOwnTx(user.tenantId, user.id, refBet))?.roundRef || null;
  await refuseIfRoundVoided({
    provider: CRYPTOGAME_PROVIDER, tenantId: user.tenantId, userId: user.id,
    gameCode: game.code, roundRef: voidRoundRef, txRef: refBet, verb: 'win', cents: amount,
  }, (at) => cgVoidedRoundError('win', at));

  // 注单号补号时的日期段按租户时区切。事务外取,带缓存。
  const tz = await reportTzOf(user.tenantId);

  try {
    const result = await prisma.$transaction(async (tx) => {
      const userAcc = await getOrCreateAccount(tx, { tenantId: user.tenantId, type: 'USER', currency: ACCOUNT_CURRENCY, userId: user.id });
      const houseAcc = await getOrCreateAccount(tx, { tenantId: user.tenantId, type: 'HOUSE', currency: ACCOUNT_CURRENCY });
      const entry = await postJournal(tx, {
        tenantId: user.tenantId, type: 'PAYOUT', reference: txRef,
        // 锚 = 供应商的交易号,正是 `(provider, txRef)` 那条跨玩家唯一约束的锚。
        idempotencyKey: `wallet:${CRYPTOGAME_PROVIDER}:${txRef}`,
        metadata: { provider: CRYPTOGAME_PROVIDER, game: game.code, roundRef: roundId, referenceTxRef: refBet },
        postings: [
          { account: houseAcc, amount: -amount },
          { account: userAcc, amount },
        ],
      });
      // 原 BET 行**查一次、两用**:归日继承(下面)+ 这一局的注单号(D-124 补号)。
      // 注单号上线之前这里是 `??` 短路、回调带了归日就不查库;现在补号总要知道原注是哪一局,
      // 所以每笔派彩固定多这一次查询 —— 合成一次,而不是为两件事各查一遍。
      const refBetRow = await tx.providerTransaction.findFirst({
        where: { provider: CRYPTOGAME_PROVIDER, tenantId: user.tenantId, userId: user.id, txRef: refBet },
        select: { provider: true, tenantId: true, userId: true, gameCode: true, roundRef: true, txRef: true, type: true, roundSettleTime: true },
      });
      await tx.providerTransaction.create({
        data: {
          provider: CRYPTOGAME_PROVIDER, tenantId: user.tenantId, userId: user.id, type: 'WIN',
          gameCode: game.code, roundRef: roundId, txRef, amount, currency: cgCurrency(),
          journalEntryId: entry.id, referenceTxRef: refBet,
          // **归日**(v1.1 §5.3/§10):对方 v1.1 起 /win 载荷已带 roundSettleTime(与 /bet 同源);
          // 优先取回调携带值,缺失时(对方尚未部署 v1.1)用原 BET 的继承。两者结果对方已书面
          // 确认恒一致,此写法天然兼容对方"部署前/后"两个阶段,无返工。
          // 仍为 null(对方旧版 + 原注也无)则落 null,进结算的未归日桶,不拒派彩。
          roundSettleTime: cgRoundSettleTime(body.roundSettleTime) ?? refBetRow?.roundSettleTime ?? null,
        },
      });
      // 注单号(D-124):派彩沿用这一局下注时的号;上线前的老注还没号就补一个。
      // 锚从**原 BET 行**算,不从本笔派彩的 roundId 算 —— 派彩的 roundId 可能缺席(对方只保证回指原注),
      // 而原注才是「这一局有下注」的那个事实。找不到原注 = 我方没有这一局的下注,不发号。
      if (refBetRow?.type === 'BET') await ensureProviderRoundNo(tx, refBetRow, tz);
      // round.settled 与派彩同事务;聚合**必须带 gameCode**:对方 roundId 只是场次号,
      // 跨游戏可撞号 —— 不带 gameCode 会把另一款游戏同号场次的注并进本局(REF-L1 超额)。
      // 事件 roundRef 用复合键 `{ext}:{roundId}`,返佣锚 = `cg:{ext}:{roundId}`。
      // **改调统一出口**(2026-09-15,T06 §3.1):聚合与局键(复合键 `{ext}:{roundId}`)
      // 的拼法收在 `providerRoundSettled.emitProviderRoundSettled` 一处,不在这里手拼。
      if (roundId) {
        await emitProviderRoundSettled(tx, {
          provider: CRYPTOGAME_PROVIDER, tenantId: user.tenantId, userId: user.id,
          gameCode: game.code, rawRoundRef: roundId, txRef, source: 'realtime',
        });
      }
      const after = await tx.account.findUnique({ where: { id: userAcc.id } });
      return { balance: centsToCg(after?.balance ?? 0n), transactionId: txRef };
    });
    try {
      const tenant = await tenantById(user.tenantId);
      if (tenant) await evaluateBigWin({ tenant, userId: user.id, currency: ACCOUNT_CURRENCY, payoutAmount: amount, source: `cg:${game.ext}` });
    } catch (e) { await noteRiskEvalFailure('big_win', user.tenantId, e); /* never break settlement */ }
    return result;
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      const own = await findOwnProviderTx(CRYPTOGAME_PROVIDER, user.tenantId, user.id, txRef); // 同 bet:他人撞号不装成功
      if (txRefConflictVerdict(own) === 'own') return { balance: centsToCg(await balanceCents(user.tenantId, user.id)), transactionId: txRef };
      throw new CgWalletError(CgError.BAD_PARAMS, 'txRef_conflict');
    }
    // 补号连撞(D-123):5000,对方重投 —— 整笔派彩已回滚,重投时再发一次号。
    if (e instanceof RoundNoExhaustedError) throw new CgWalletError(CgError.BUSY, 'round_no_exhausted');
    throw e;
  }
}

// ── rollback:退款(超集:部分金额 + 同一 BET 多笔,Σ ≤ 原注)────────────────
export async function cgRollback(body: Record<string, unknown>) {
  assertCurrency(body.currency);
  const txRef = String(body.transactionId ?? '');
  const refBet = String(body.referenceTransactionId ?? '');
  if (!txRef || !refBet) throw new CgWalletError(CgError.BAD_PARAMS, 'transactionId/reference_missing');
  const user = await resolvePlayer(body.playerId, { requireActive: false });

  const existing = await findOwnTx(user.tenantId, user.id, txRef);
  if (existing) {
    return { balance: centsToCg(await balanceCents(user.tenantId, user.id)) };
  }

  const bet = await findOwnTx(user.tenantId, user.id, refBet);
  // 找不到原 bet → 1006(对方契约明写;不学 PP 的零额 no-op —— 契约优先)。
  if (!bet || bet.type !== 'BET') throw new CgWalletError(CgError.TXN_NOT_FOUND, 'transaction_not_found');

  // **金额必传**(2026-07-27 对方书面确认 Q20:三个回调恒带 amount + currency,
  // 手册 §5.4 样例漏写是文档笔误)。此前的兜底是"没传就退剩余全额" —— 有了这句保证之后,
  // 那个兜底反而是最危险的分支:对方真漏传一次,玩家一次押三项只撤一项,我方会把三项的钱全退回去。
  // 现在 fail-closed:缺金额直接拒,那一笔失败且有信号,好过静默多退。
  if (body.amount === undefined || body.amount === null || String(body.amount) === '') {
    throw new CgWalletError(CgError.BAD_PARAMS, 'amount_required');
  }

  // 反转打码/经验的准备**全部在事务外**(与下注路径同口径):`gameGroupKey` 要查游戏目录,
  // 放进资金事务里一旦抛错会打断整笔回滚 —— 而回滚是对方已认定的事实。
  // 原 BET 行的 gameCode 可空(schema),为空时按无分组口径重算,不报错。
  const rbGameCode = bet.gameCode ?? '';
  const rbTenant = await tenantById(user.tenantId);
  // ⚠️ **这里不再查 `gamePlaneKeys`**(2026-09-08 T13)。它原来只喂 `vipXpDelta` 的第四个
  // 参数,而经验改按有效投注系数算之后那个参数已经没人读 —— 留着就是每笔回滚白发三条查询。
  // **勘误(2026-09-09 T02)**:本段原写「下注那条路仍然要查」—— 已不成立,
  // 那份 key 当时是给 `recordWagering` 解析存量 v1 打码快照用的,而打码改读租户当前配置后
  // 下注路径上那次查询也删了。本文件上下两段现在**都不查**它。
  // 原注**归哪一天**(租户时区)。只用于判「这笔回滚是不是在日结之后才到」——
  // 精确定位计提行靠的是锚行自己存的 dateKey,不是这个值。
  const rbDateKey = rebateDateKey(bet.createdAt, rbTenant ? tenantTzOffsetMin(rbTenant) : DEFAULT_TZ_OFFSET_MIN);
  // 经验按**有效投注系数**退,而系数 2026-09-09 起按场馆行取价(T02)—— 所以这条路
  // 也要自己解析一次归属(下注那条路的解析结果没有存下来,拿不到)。
  // **事务外 + best-effort**,与本文件上半段同一条纪律:一次场馆查库失败绝不能打断
  // 一笔对方已经认定的回滚。三态别压成一个:命中 `key` / 归不到 `null` / 查库失败 `undefined`。
  // ⚠️ **原 BET 行的 gameCode 可空**(schema),空码解析不出任何东西 —— 那是「没解析出来」
  //    而不是「归不到场馆」,所以整个跳过解析、停在 `undefined`(= 100%,与改造前逐位等价)。
  //    写成 `null` 的话这类注会**退不掉经验**,而当初入账是按真实码算的。
  let rbVenueKey: string | null | undefined;
  if (rbGameCode) {
    try { rbVenueKey = (await venueOfGame(user.tenantId, rbGameCode, 'provider'))?.key ?? null; } catch { rbVenueKey = undefined; }
  }

  // 注单号补号时的日期段按租户时区切。事务外取,带缓存。
  const tz = await reportTzOf(user.tenantId);

  try {
    const out = await prisma.$transaction(async (tx) => {
      // **锁 BET 行**再算已回滚合计 —— 并发两笔 rollback 同时读旧合计会双退。
      // Prisma 无 findFirst FOR UPDATE,用原生 SQL(库内 id 唯一)。
      await tx.$queryRaw`SELECT id FROM "ProviderTransaction" WHERE id = ${bet.id} FOR UPDATE`;
      const rolled = await tx.providerTransaction.aggregate({
        where: { provider: CRYPTOGAME_PROVIDER, tenantId: user.tenantId, userId: user.id, type: 'REFUND', referenceTxRef: refBet },
        _sum: { amount: true },
      });
      const already = rolled._sum.amount ?? 0n;
      const remaining = bet.amount - already;
      const amount = cgToCents(body.amount);
      if (amount <= 0n || amount > remaining) throw new CgWalletError(CgError.BAD_PARAMS, 'rollback_exceeds_bet');

      const userAcc = await getOrCreateAccount(tx, { tenantId: user.tenantId, type: 'USER', currency: ACCOUNT_CURRENCY, userId: user.id });
      const houseAcc = await getOrCreateAccount(tx, { tenantId: user.tenantId, type: 'HOUSE', currency: ACCOUNT_CURRENCY });
      const entry = await postJournal(tx, {
        tenantId: user.tenantId, type: 'ADJUSTMENT', reference: txRef,
        // 锚 = 供应商的交易号,正是 `(provider, txRef)` 那条跨玩家唯一约束的锚。
        idempotencyKey: `wallet:${CRYPTOGAME_PROVIDER}:${txRef}`,
        metadata: { provider: CRYPTOGAME_PROVIDER, kind: 'rollback', game: bet.gameCode, referenceTxRef: refBet, roundRef: bet.roundRef },
        postings: [
          { account: houseAcc, amount: -amount },
          { account: userAcc, amount },
        ],
      });
      await tx.providerTransaction.create({
        data: {
          provider: CRYPTOGAME_PROVIDER, tenantId: user.tenantId, userId: user.id, type: 'REFUND',
          gameCode: bet.gameCode, roundRef: bet.roundRef, txRef, amount, currency: cgCurrency(),
          journalEntryId: entry.id, referenceTxRef: refBet,
          // **归日**(v1.1 §5.4/§10):优先取回调携带值(对方 v1.1 起 /rollback 也带,与 /bet
          // 同源),缺失回落原注继承(bet 已在手)。回滚把对应 BET 冲销,两者必须落同一天 ——
          // 对方书面确认两种取值恒一致,兜底继承保证对方部署 v1.1 之前也不错。见 cgWin 同处注释。
          roundSettleTime: cgRoundSettleTime(body.roundSettleTime) ?? bet.roundSettleTime,
          // refundsTxRef 恒 NULL:那一列挂着 PP 的「每 BET 至多一笔 REFUND」唯一约束,
          // cryptogame 的多笔回滚安全由上面的锁内 Σ 复检保证(schema 注释)。
        },
      });
      // 注单号(D-124):回滚沿用这一局下注时的号;上线前的老注还没号就补一个(日期段按原注那一刻)。
      await ensureProviderRoundNo(tx, bet, tz);
      // **「这一注不算数了」走唯一冲正入口**(2026-09-04 盘点 #1)。四样副作用逐样表态,
      // 缺一样编译不过 —— 此前这里是三行直调,而**返水那一样从来没写过**:
      // 注被撤销了,基于它算出的返水照样躺在玩家的可领取里(方向是多发,且完全静默)。
      //
      // 比例一律传**累计已回滚额 / 原注额**(不是本次额)—— 反转按「目标 = 推进额 × 比例,
      // 再减已冲正的那一段」算,这个口径才幂等:同一笔回滚重投不会二次扣。传本次额的话,
      // 400 + 600 两笔退完本金全退、打码却残留 40%(2026-07-29 实测复现)。
      // 分母取库内 BET 行金额,不信回调传参。
      const rev = await reverseRoundEffects(tx, {
        tenantId: user.tenantId, userId: user.id, reason: 'cg_rollback',
        wagering: { refKeys: [`cg:${refBet}`], ratioNum: already + amount, ratioDen: bet.amount },
        // 经验按**本次回滚额**重算回退(部分回滚只退相应部分)。
        vipXp: { deltaCents: vipXpDelta(rbTenant, rbGameCode, amount, { venueKey: rbVenueKey }) },
        // 返佣:旧逐局佣金(2026-09-17 之前按整局净亏计提的存量行)按局整条冲回;
        // 新规则按天结算,不再有逐局重算(原「下一次投递按扣掉回滚的净额重算」已随逐局计佣删除)。
        // 旧逐局佣金按局冲(没有局号就没有旧行可冲);新按天佣金按原注那一天判是否已结。
        referral: {
          roundAnchors: bet.roundRef
            ? [providerRoundAnchor(
              CRYPTOGAME_PROVIDER, eventRoundRef(CRYPTOGAME_PROVIDER, gameExtOf(CRYPTOGAME_PROVIDER, bet.gameCode ?? ''), bet.roundRef),
            )]
            : [],
          dateKey: rbDateKey,
        },
        // 返水锚与订阅者计提时逐字同源(`{codePrefix}:{betTxRef}`),拼不一样 = 冲正找不到计提行。
        rebate: { anchors: [`cg:${refBet}`], dateKey: rbDateKey, ratioNum: already + amount, ratioDen: bet.amount },
      });

      const after = await tx.account.findUnique({ where: { id: userAcc.id } });
      return { balance: centsToCg(after?.balance ?? 0n), leaked: rev.wageringLeakCents, rev };
    });
    if (out.leaked > 0n) {
      await raiseBonusLeakFlag({
        tenantId: user.tenantId, userId: user.id, cents: out.leaked,
        source: 'cg_rollback', refKey: `cg:${refBet}`,
      }).catch(() => {});
    }
    // 没撤成 / 追不回的部分要留痕(事务外 + base client,熬得过回滚)。**接受「不追」,
    // 不接受「看不见」** —— 计数恒为 0 或没有落点的话,D-5 那条接受项就不成立。
    await noteReversalAnomaly(user.tenantId, 'cg_rollback', out.rev);
    return { balance: out.balance };
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      const own = await findOwnProviderTx(CRYPTOGAME_PROVIDER, user.tenantId, user.id, txRef); // 同 bet:他人撞号不装成功
      if (txRefConflictVerdict(own) === 'own') return { balance: centsToCg(await balanceCents(user.tenantId, user.id)) };
      throw new CgWalletError(CgError.BAD_PARAMS, 'txRef_conflict');
    }
    // 补号连撞(D-123):5000,对方重投 —— 这笔回滚整笔没落账,重投时再发一次号。
    if (e instanceof RoundNoExhaustedError) throw new CgWalletError(CgError.BUSY, 'round_no_exhausted');
    throw e;
  }
}
