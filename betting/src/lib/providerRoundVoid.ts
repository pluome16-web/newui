import 'server-only';
import { prisma } from './prisma';
import { providerRoundKey } from './providerCapabilities';
import { voidTxRef } from './pendingRoundsSpec';
import { raiseVoidedRoundCreditFlag } from './risk';
import { roundBetState, lastOffsetLeg } from './providerRoundStateSpec';

/**
 * **「这一局已经不成立了吗」—— 两家无缝钱包入账步骤共用的那一道检查**
 * (2026-09-15,战役「三方游戏修复」T01 · 盘点 #3;同日 D-258 ② 扩进契约对照 K-01「对方自己取消过的局」)。
 *
 * 两种「不成立」,**一个判定、两档拒绝码**:
 * ① **我方人工作废**:运营在平台悬单表点了「作废退回」,本金已退、四样副作用已冲。两家都挂。
 * ② **对方自己取消过**(K-01):对方发过「取消整局」之类的退款,这一局的下注已被全部冲抵(净下注为 0),
 *    之后又发来派彩 / 完结 / 重新结算。**只有 EliteHubz 挂**(对方文档 1190 / 1309 / 2601 行有专码
 *    403 Game Round Refunded;cryptogame 的派彩行也回指原注,按冲抵口径会被误读,见 `providerRoundStateSpec`)。
 * 两种情形照付都是**本金退了、彩金又进来**,账是平的、零报错。
 *
 * ── 三条口径 ────────────────────────────────────────────────────────────────
 * ① **局锚不许手拼**:`providerRoundKey` + `voidTxRef` 从 T09 那边取;冲抵口径从 `roundBetState` 取
 *    (与 EliteHubz 退款族 `ehLockRound` 同一份投影)。
 * ② **人工作废先判**:人工作废写的 `REFUND` 行同样让净下注为 0,先判它才能回原来那一档码(401 / 1006)。
 * ③ **调用位置**:只挂在「会让玩家余额出现新入账」的步骤上,且**排在幂等短路之后**;逐项表态在
 *    `test/providerCreditSteps.ts`。取消整局 → 重开局之后,重开写回的下注腿让净下注回正,检查自然放行。
 *
 * 隔离:查询带 `(provider, tenantId, userId)` 三重作用域(局键里已含玩家,租户是纵深)。
 */

export interface RoundVoidProbe {
  provider: string;
  tenantId: string;
  userId: string;
  /** 平台游戏码(与作废写侧同一个值 —— 作废按下注行的 `gameCode` 算局键)。 */
  gameCode: string | null;
  /** 对方局号;缺席传 null(局键回落到 `txRef`)。 */
  roundRef: string | null;
  /** 局号缺席时参与局键的那笔交易号(与作废写侧同源:下注行的 `txRef`)。 */
  txRef: string;
}

/** 这一局的人工作废时刻;没作废回 null。 */
export async function voidedRoundAt(p: RoundVoidProbe): Promise<Date | null> {
  const key = providerRoundKey({
    provider: p.provider, userId: p.userId, gameCode: p.gameCode, roundRef: p.roundRef, txRef: p.txRef,
  });
  const row = await prisma.providerTransaction.findFirst({
    where: { provider: p.provider, tenantId: p.tenantId, userId: p.userId, txRef: voidTxRef(key) },
    select: { createdAt: true },
  });
  return row?.createdAt ?? null;
}

export interface RoundCreditCheck {
  /**
   * 这一局原始下注行几笔;**只在调用方要求判「对方取消过」时才算**,否则 null。
   * 调用方拿它判契约对照 K-10「派彩 / 完结局内无下注」(照常入账,只计数)。
   */
  betRows: number | null;
}

/**
 * 不成立就拒,**并留一条运营看得见的信号**;成立则原样返回。
 *
 * 拒了之后 T09 那张「作废之后对方又动了这一局」的表就数不到这一笔(被拒的请求不落行)——
 * 所以「有人知道」由这里承担:风控标记 + 运营通知(`raiseVoidedRoundCreditFlag`,10 分钟去重,
 * 详情里 `cause` 分得开是哪一种)。信号发不出去**不能**反过来让这道检查放行。
 *
 * @param reject 人工作废时各家自己的错误(对方码表不同)。
 * @param opts.rejectRefunded 传了 = 这一家还要判「对方自己取消过」,命中时用它给的错误(可异步:要回退款那笔的快照)。
 */
export async function refuseIfRoundVoided(
  p: RoundVoidProbe & {
    /** 被拒的是哪个动词(win / complete / resettle)—— 进风控标记,运营要说得出是哪一步。 */
    verb: string;
    /** 对方想入账的金额(分)。0 也要报 —— 0 元派彩同样可能带完结事件。 */
    cents: bigint;
  },
  reject: (voidedAt: Date) => Error,
  opts?: { rejectRefunded?: (lastRefundJournalEntryId: string | null) => Promise<Error> },
): Promise<RoundCreditCheck> {
  const flag = (voidedAt: Date, cause: 'manual_void' | 'provider_cancelled') => raiseVoidedRoundCreditFlag({
    tenantId: p.tenantId, userId: p.userId, provider: p.provider,
    gameCode: p.gameCode ?? '', roundRef: p.roundRef ?? p.txRef, verb: p.verb, cents: p.cents, voidedAt, cause,
  }).catch(() => { /* 信号发不出去不能反过来让这道检查放行 */ });

  const voidedAt = await voidedRoundAt(p);
  if (voidedAt) {
    await flag(voidedAt, 'manual_void');
    throw reject(voidedAt);
  }
  if (!opts?.rejectRefunded || p.roundRef === null) return { betRows: null };

  const rows = await prisma.providerTransaction.findMany({
    where: {
      provider: p.provider, tenantId: p.tenantId, userId: p.userId,
      gameCode: p.gameCode, roundRef: p.roundRef,
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { txRef: true, type: true, amount: true, referenceTxRef: true, journalEntryId: true, createdAt: true },
  });
  const state = roundBetState(rows);
  if (state.cancelled) {
    const lastRefund = lastOffsetLeg(rows);
    await flag(lastRefund?.createdAt ?? new Date(), 'provider_cancelled');
    throw await opts.rejectRefunded(lastRefund?.journalEntryId ?? null);
  }
  return { betRows: state.betRows };
}
