/**
 * **一局在我方库里的「冲抵」状态** —— 纯函数、无 IO、无 `server-only`(单测直接喂数据跑)。
 *
 * 2026-09-15,战役「三方游戏修复」T01 · 契约对照 K-01(裁决 D-258 ②)。
 *
 * ── 为什么抽出来 ──────────────────────────────────────────────────────────
 * 「每一行原始下注 / 派彩被冲掉了多少」原来只在 EliteHubz 退款族的 `ehLockRound` 里算一遍。
 * K-01 要在派彩 / 完结 / 重新结算入口判「这一局是不是已经被对方取消了」,要的正是同一个数 ——
 * 各写一遍的形态是「退款族认为本金已退完,入账那边认为还没退」,两边代码单看都对。
 * 所以投影只有这一份,`ehLockRound` 与作废检查共用件都调它。
 *
 * ── 冲抵的口径(与 `ehLockRound` 原文同一算法,搬过来而不是改)─────────────────
 * · 回指原行的 `REFUND` / `WINBACK` = 冲掉那一行(退本金 / 收回派彩;人工作废写的也是 `REFUND`);
 * · 其余回指行(`BET` / `WIN` 重开局写回、`ADJUST` 调整腿)= 把冲抵**反过来**;
 * · 没有回指的 `BET` / `WIN` 才是原始交易;回指别人的行是腿,不再被当成原始交易冲。
 * 腿方向的字面值解读在 `providerTxnNet.refundLegOffsetSign`(值集合只在那一个文件解读)。
 *
 * ⚠️ 这是 **EliteHubz 退款族 + 人工作废** 的腿语义。cryptogame 的 `WIN` 行也回指原注
 * (`referenceTxRef` = 原 BET),按这份口径会被误读成「重开局的腿」—— 所以 cryptogame
 * **不调「对方取消过」那一档**(它只挂人工作废检查),见 `providerRoundVoid.refuseIfRoundVoided`。
 */
import { refundLegOffsetSign, isOffsetLegType } from './providerTxnNet';

export interface RoundLedgerRow {
  txRef: string;
  /** 我方 `ProviderTransaction.type`(BET / WIN / REFUND / WINBACK / ADJUST / CREDIT / COMPLETE …)。 */
  type: string;
  /** 金额恒为正(schema 既有不变量),方向由 `type` 承担。 */
  amount: bigint;
  referenceTxRef: string | null;
}

export interface ProjectedRoundRow {
  txRef: string;
  type: 'BET' | 'WIN';
  amountCents: bigint;
  /** 已冲抵合计,≥ 0。 */
  refundedCents: bigint;
}

/** 原始下注 / 派彩行 + 每行已冲抵多少。顺序保留输入顺序(调用方按 createdAt, id 排好)。 */
export function projectRoundRows(db: readonly RoundLedgerRow[]): ProjectedRoundRow[] {
  const offset = new Map<string, bigint>();
  for (const r of db) {
    if (!r.referenceTxRef) continue;
    const sign = refundLegOffsetSign(r.type);
    offset.set(r.referenceTxRef, (offset.get(r.referenceTxRef) ?? 0n) + sign * r.amount);
  }
  return db
    .filter((r) => !r.referenceTxRef && (r.type === 'BET' || r.type === 'WIN'))
    .map((r) => {
      const off = offset.get(r.txRef) ?? 0n;
      return { txRef: r.txRef, type: r.type as 'BET' | 'WIN', amountCents: r.amount, refundedCents: off > 0n ? off : 0n };
    });
}

export interface RoundBetState {
  /** 原始下注行几笔。0 = 这一局在我方库里一笔下注都没有。 */
  betRows: number;
  /** 未被冲抵的下注合计(分,≥ 0)。 */
  netBetCents: bigint;
  /**
   * **这一局已被取消**:有下注,但下注已全部冲抵(净下注为 0)。
   * 取消整局 → 重开局之后,重开写回的 BET 腿把冲抵反过来,净下注回到正数,这里就回到 false。
   */
  cancelled: boolean;
}

export function roundBetState(db: readonly RoundLedgerRow[]): RoundBetState {
  const bets = projectRoundRows(db).filter((r) => r.type === 'BET');
  let net = 0n;
  for (const b of bets) {
    const left = b.amountCents - b.refundedCents;
    if (left > 0n) net += left;
  }
  return { betRows: bets.length, netBetCents: net, cancelled: bets.length > 0 && net === 0n };
}

/** 最后一笔冲抵腿(退本金 / 收回派彩);输入按 createdAt, id 升序。拒绝回对方时要回它的起止余额。 */
export function lastOffsetLeg<T extends RoundLedgerRow>(db: readonly T[]): T | null {
  for (let i = db.length - 1; i >= 0; i -= 1) {
    const r = db[i];
    if (r.referenceTxRef && isOffsetLegType(r.type)) return r;
  }
  return null;
}
