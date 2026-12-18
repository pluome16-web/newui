// EliteHubz 退款族的**判定层**(纯函数、无 IO、无 `server-only` —— 单测直接喂数据跑,纪律 ②ˣ)。
//
// PRD `docs/prd/2026-09-05-elitehubz-production-readiness.md` §3.1;对方文档
// **v1.19.4 §2.6 / §2.7 / §2.12 是唯一权威**(本机 `~/Documents/project/baowang/游戏对接/`,不入库)。
// 本文件只回答「这一笔该动多少钱、往哪个方向、允不允许把余额压成负」;
// 谁来锁行、谁写 `ProviderTransaction`、谁调 `reverseRoundEffects`,都在 T06 的钱包里。
//
// ── 为什么判定要单独成层 ────────────────────────────────────────────────────
// 退款族有七个入口(五个 `/refund` 子类型 + Win Type 3 Resettle + `/reopenround`),
// 每一个都会把玩家余额压成负数。把「退多少」散在钱包的七个分支里,等于同一条
// 「合计不超未退回部分」的判据写七遍 —— 而漏掉的那一遍不会报错,只会多退钱。
//
// ── 金额口径 ────────────────────────────────────────────────────────────────
// 一律 **BigInt 分**,禁浮点。对方回调的 `Amount` 是最多 4 位小数的字符串,
// 由调用方用 `src/integrations/elitehubz/spec.ts` 的 `ehToCents` 转好再传进来
// (那个文件带 `node:crypto`,本层不引它 —— 引了就再也进不了客户端闭包)。

/** `/refund` 的 `Type`(对方 §2.7 请求表)。 */
export const EH_REFUND_TYPE = {
  CANCEL_ROUND: 4,
  ADJUST: 8,
  CANCEL_ROUND_TXN: 9,
  RELEASE_RESERVE: 11,
  UNSETTLE: 17,
} as const;

/** `/reopenround` 的 `Type`(对方 §2.12 参数表,文档 1867 行)。 */
export const EH_REOPEN_TYPE = 18;

/**
 * 同一份文档 1905 行**请求示例**写的是 `"Type": 15`(修订 1.13 声称改过这个笔误,示例没改)。
 * 2026-09-15 T01 · 契约对照 K-05,PO 拍板:**18 与 15 都收,15 另记「契约偏离」**,其它值参数错;联调确认后再收紧。
 */
export const EH_REOPEN_TYPE_DOC_EXAMPLE = 15;

/** 重开局 Type 的判定。`deviation` = 照常受理但要计数(见 `EH_REOPEN_TYPE_DOC_EXAMPLE`)。 */
export function ehReopenTypeVerdict(type: number): 'ok' | 'deviation' | 'reject' {
  if (type === EH_REOPEN_TYPE) return 'ok';
  if (type === EH_REOPEN_TYPE_DOC_EXAMPLE) return 'deviation';
  return 'reject';
}

/**
 * 每个需要 `OriginalTransactionId` 的 `/refund` 子类型,**原交易必须是哪一类行**(契约对照 K-12)。
 * 对方的唯一性是「局号 + 交易号 + 类型」组合(文档 887 行)—— 同一个交易号可以跨类型复用,
 * 只按交易号取第一条的话,收回派彩(17)会被解析到同号的下注行上。
 */
export const EH_REFUND_ORIGINAL_TYPES: Partial<Record<number, readonly EhRoundRow['type'][]>> = {
  9: ['BET', 'WIN'],
  17: ['WIN'],
};

/**
 * 对方的 `OriginalTransactionId` → **我方那一行的 `txRef`**,按子类型要求的行类型**精确匹配**。
 *
 * 两者不是同一个串:对方给的是它自己的交易号(`EHW-1`),我方的锚是 `{厂商}:{局号}:{交易号}:{类型}`。
 * 反向拆:锚的**倒数第二段是交易号**(局号可能自带冒号,所以从尾部数);`#n` 腿后缀不影响倒数第二段。
 *
 * 找不到、或同类型下命中多行(说不清是哪一笔)→ 把原串原样交回,由判定层回 `TXN_NOT_FOUND` ——
 * **不在这里替判定层猜**。
 */
export function resolveOriginalTxRef(
  rows: readonly EhRoundRow[], originalTxId: string | null, allowedTypes: readonly EhRoundRow['type'][],
): string | null {
  if (!originalTxId) return null;
  const hits = rows.filter((r) => {
    if (!allowedTypes.includes(r.type)) return false;
    const parts = r.txRef.split(':');
    return parts.length >= 2 && parts[parts.length - 2] === originalTxId;
  });
  return hits.length === 1 ? hits[0].txRef : originalTxId;
}

/**
 * 重新结算时,局内**还有未收回余额的派彩行**有几笔(契约对照 K-11)。
 * 判定层只收回最后一笔(`planEhResettle`);≥ 2 时文档「退回前次派彩」是单笔还是合计说不清 ——
 * PO 拍板照旧只收回最后一笔,**另记契约偏离**,去函确认后再定。
 */
export function resettleUnrefundedWinCount(rows: readonly EhRoundRow[]): number {
  return rows.filter((r) => r.type === 'WIN' && r.amountCents - r.refundedCents > 0n).length;
}

/**
 * 我方库内该局的一行摘要(`ProviderTransaction` 的投影)。
 *
 * `refundedCents` = **这一行已经被冲抵掉多少**(正数,分):
 * BET 行 = 已退还给玩家的本金;WIN 行 = 已从玩家手里收回的派彩。
 * 由调用方在锁内按 `referenceTxRef` 求和得到(照 `cgRollback` 的形态),
 * **不在本层算** —— 本层看不到库,算出来的只会是一个过期值。
 */
export interface EhRoundRow {
  txRef: string;
  /** 我方 `ProviderTransaction.type`。Resettle 也落 WIN(对方语义上它是一笔新的派彩)。 */
  type: 'BET' | 'WIN' | 'REFUND' | 'CREDIT';
  /** 该行原始金额,**正数**,分。 */
  amountCents: bigint;
  /** 已冲抵合计,正数,分。0 = 一分没冲过。 */
  refundedCents: bigint;
}

/** 一条腿 = 「哪一行被动了多少」。给 T06 写 REFUND 行与算副作用比例用。 */
export interface EhRefundLeg {
  /** 被冲的原行 `txRef`;Adjust 无前置交易时为 null。 */
  refTxRef: string | null;
  /** 本次动了多少,**正数**,分。方向看 `kind`。 */
  amountCents: bigint;
  kind:
    | 'refundBet' // 退还本金,玩家 +
    | 'clawbackWin' // 收回派彩,玩家 −
    | 'redeductBet' // 重开局:重新扣本金,玩家 −
    | 'restoreWin' // 重开局:重新派彩,玩家 +
    | 'payWin' // Resettle 派新彩,玩家 +
    | 'adjust'; // Adjust:无前置交易的调整,方向看金额符号
}

export type EhRefundRejectCode =
  /** 对方给的参数与我方算出的不符,或不符合对方自己文档写的取值范围。 */
  | 'BAD_PARAMETER'
  /** `OriginalTransactionId` 在我方库里找不到,或该局一行都没有。 */
  | 'TXN_NOT_FOUND'
  /** 本次要退的超过该笔**未退回**部分。 */
  | 'EXCEEDS_REMAINING'
  /** 已经冲干净了,没有可冲的余额。 */
  | 'ALREADY_REVERSED'
  /** 我方不做这条流(Release reserve)。 */
  | 'UNSUPPORTED'
  /** 重开局但该局没有「已取消」的锚。 */
  | 'NOT_CANCELLED'
  /**
   * 重新结算的这一局在我方库里**一笔下注都没有**(2026-09-15,战役「三方游戏修复」T01 · 盘点 #2)。
   * 没有注就没有「这笔彩金是从哪一注赢来的」,照付 = 一条不设上限的入账通道。
   */
  | 'NO_BET';

export interface EhRefundReject {
  ok: false;
  code: EhRefundRejectCode;
  /** 人话,直接进异常计数与运维告警 —— 静默失败是最坏形态。 */
  message: string;
}

export interface EhRefundPlan {
  ok: true;
  /**
   * 玩家余额的**净变动**,有符号,分。正 = 加钱,负 = 扣钱。
   * 一次回调 = 一张凭证 = 这一个数(锚是回调那个 `txRef`);`legs` 只是它的分解。
   */
  deltaCents: bigint;
  legs: EhRefundLeg[];
  /**
   * 传给 `postJournal` 的 `allowNegative`。
   *
   * **口径 = 「这一笔是不是在扣钱」**,不是「这个子类型允不允许负」——
   * 净变动为正时开它没有意义(贷记本来就不受防穿透约束),而多开一处
   * 就多一处将来被别人照抄到非退款路径上的先例(PRD P-6:只在退款族放开)。
   */
  allowNegative: boolean;
  /** Adjust 正数:没有前置下注,要再过一道 §3.2 的无锚入账阈值闸(`unanchoredCreditSpec`)。 */
  needsUnanchoredGate: boolean;
  /** `round` = 整局冲正(T06 调 `reverseRoundEffects`);`transaction` = 只动一笔。 */
  scope: 'round' | 'transaction';
}

export type EhRefundOutcome = EhRefundPlan | EhRefundReject;

function reject(code: EhRefundRejectCode, message: string): EhRefundReject {
  return { ok: false, code, message };
}

/** 未冲抵部分。异常数据(已冲 > 原额)夹到 0,不返回负数 —— 负的 remaining 会让上限判定反向放行。 */
function remainingOf(row: EhRoundRow): bigint {
  const left = row.amountCents - row.refundedCents;
  return left > 0n ? left : 0n;
}

function plan(p: Omit<EhRefundPlan, 'ok' | 'allowNegative'> & { allowNegative?: boolean }): EhRefundPlan {
  return {
    ok: true,
    deltaCents: p.deltaCents,
    legs: p.legs,
    // 见 `allowNegative` 的注释:按方向给,不按子类型给。
    allowNegative: p.allowNegative ?? p.deltaCents < 0n,
    needsUnanchoredGate: p.needsUnanchoredGate,
    scope: p.scope,
  };
}

export interface EhRefundInput {
  /** 对方 `Type`。 */
  type: number;
  /**
   * 对方 `Amount` 折成的分,有符号;缺字段传 `null`。
   * 对方文档 §2.7 请求表写死了每个子类型的取值:4/9/11 恒 0、17 恒负、8 正负都可。
   */
  amountCents: bigint | null;
  /** 对方 `OriginalTransactionId`;没有传 null。 */
  originalTxRef: string | null;
  /** 我方库内**该局**的全部行(含已写的 REFUND 行不必传,冲抵合计走 `refundedCents`)。 */
  rows: readonly EhRoundRow[];
}

/**
 * `/refund` 五子类型的判定。
 *
 * **共同规则(PRD §3.1)**:
 * - 多笔退款合计不超该笔未退回部分 —— 靠 `refundedCents`,调用方必须在**锁内**求和;
 * - 回调 `Amount` 与我方算出的不符(Cancel round 带非 0、Unsettle 带正数)→ 拒 `BAD_PARAMETER`,
 *   **不按对方数发**。这条是本层存在的主要理由:对方发错一次,我方按它发就是真实资损。
 */
export function planEhRefund(input: EhRefundInput): EhRefundOutcome {
  switch (input.type) {
    case EH_REFUND_TYPE.CANCEL_ROUND:
      return planCancelRound(input);
    case EH_REFUND_TYPE.CANCEL_ROUND_TXN:
      return planCancelRoundTxn(input);
    case EH_REFUND_TYPE.UNSETTLE:
      return planUnsettle(input);
    case EH_REFUND_TYPE.ADJUST:
      return planAdjust(input);
    case EH_REFUND_TYPE.RELEASE_RESERVE:
      // 非目标:我方没有 Reserve 流,对方这条只在 Reserve 局里出现(§2.5 注 1)。
      // 拒 + 计数,**不静默当成功** —— 当成功等于告诉对方「已退」,而我方一分没动。
      return reject('UNSUPPORTED', 'Release reserve 属 Reserve 流,我方不做 Reserve,不受理');
    default:
      // 勘误(2026-09-15,T01 · 盘点 #14):原回 `BAD_PARAMETER`(905)。905 的意思是「你参数写错了」,
      // 而对方传一个我方没实现的子类型不是参数错,是**对方在用我方没实现的能力** —— 与 Release reserve
      // 同一类事,必须回 906 并进「未实现动词」计数(路由 catch 段只认 906 记账),否则这一行只数得到一半。
      return reject('UNSUPPORTED', `未实现的 refund Type=${input.type}(对方文档 §2.7 之外的子类型),不受理`);
  }
}

/**
 * Type 4 取消整局:退还该局**全部 BET**,并**收回该局全部 WIN/Resettle 已派额**。
 *
 * 「取消整局」不是「退本金」—— 对方 §2.12 的示例写得很清楚是 `(+10 −50)`,
 * 负余额正是这么来的。只退本金的话玩家白拿 50。
 */
function planCancelRound(input: EhRefundInput): EhRefundOutcome {
  if (input.amountCents !== null && input.amountCents !== 0n) {
    return reject('BAD_PARAMETER', `Cancel round 的 Amount 必须为 0(对方 §2.7),实收 ${input.amountCents} 分`);
  }
  if (input.rows.length === 0) return reject('TXN_NOT_FOUND', '该局在我方库内一行都没有,无从取消');

  const legs: EhRefundLeg[] = [];
  let delta = 0n;
  for (const row of input.rows) {
    const left = remainingOf(row);
    if (left === 0n) continue;
    if (row.type === 'BET') {
      legs.push({ refTxRef: row.txRef, amountCents: left, kind: 'refundBet' });
      delta += left;
    } else if (row.type === 'WIN') {
      legs.push({ refTxRef: row.txRef, amountCents: left, kind: 'clawbackWin' });
      delta -= left;
    }
  }
  if (legs.length === 0) return reject('ALREADY_REVERSED', '该局已全部冲抵,没有可退的部分');
  return plan({ deltaCents: delta, legs, needsUnanchoredGate: false, scope: 'round' });
}

/** Type 9 取消指定交易:按 `OriginalTransactionId` 那一笔的**未退回部分**全额。 */
function planCancelRoundTxn(input: EhRefundInput): EhRefundOutcome {
  if (input.amountCents !== null && input.amountCents !== 0n) {
    return reject('BAD_PARAMETER', `Cancel round transaction 的 Amount 必须为 0(对方 §2.7),实收 ${input.amountCents} 分`);
  }
  if (!input.originalTxRef) return reject('BAD_PARAMETER', 'Cancel round transaction 缺 OriginalTransactionId');
  const row = input.rows.find((r) => r.txRef === input.originalTxRef);
  if (!row) return reject('TXN_NOT_FOUND', `原交易 ${input.originalTxRef} 不在该局内`);
  if (row.type !== 'BET' && row.type !== 'WIN') {
    return reject('BAD_PARAMETER', `原交易 ${row.txRef} 是 ${row.type},只有 BET / WIN 可被取消`);
  }
  const left = remainingOf(row);
  if (left === 0n) return reject('ALREADY_REVERSED', `原交易 ${row.txRef} 已全额冲抵`);
  return row.type === 'BET'
    ? plan({ deltaCents: left, legs: [{ refTxRef: row.txRef, amountCents: left, kind: 'refundBet' }], needsUnanchoredGate: false, scope: 'transaction' })
    : plan({ deltaCents: -left, legs: [{ refTxRef: row.txRef, amountCents: left, kind: 'clawbackWin' }], needsUnanchoredGate: false, scope: 'transaction' });
}

/**
 * Type 17 收回指定 Win/Resettle。`Amount` **恒负**且必须遵循(对方 §2.7 注)。
 * 可以分多笔,合计不超该笔未收回部分 —— 第三笔超额就是资损。
 */
function planUnsettle(input: EhRefundInput): EhRefundOutcome {
  if (input.amountCents === null) return reject('BAD_PARAMETER', 'Unsettle 缺 Amount');
  if (input.amountCents >= 0n) {
    return reject('BAD_PARAMETER', `Unsettle 的 Amount 必须为负(对方 §2.7),实收 ${input.amountCents} 分`);
  }
  if (!input.originalTxRef) return reject('BAD_PARAMETER', 'Unsettle 缺 OriginalTransactionId');
  const row = input.rows.find((r) => r.txRef === input.originalTxRef);
  if (!row) return reject('TXN_NOT_FOUND', `原交易 ${input.originalTxRef} 不在该局内`);
  if (row.type !== 'WIN') {
    return reject('BAD_PARAMETER', `Unsettle 的原交易必须是 Win/Resettle,${row.txRef} 是 ${row.type}`);
  }
  const want = -input.amountCents; // 正数
  const left = remainingOf(row);
  if (left === 0n) return reject('ALREADY_REVERSED', `派彩 ${row.txRef} 已全额收回`);
  if (want > left) {
    return reject('EXCEEDS_REMAINING', `本次收回 ${want} 分超过 ${row.txRef} 未收回的 ${left} 分`);
  }
  return plan({
    deltaCents: -want,
    legs: [{ refTxRef: row.txRef, amountCents: want, kind: 'clawbackWin' }],
    needsUnanchoredGate: false,
    scope: 'transaction',
  });
}

/**
 * Type 8 任意调整,正负都可,必须遵循对方的 `Amount`。
 *
 * 正数**没有前置下注**,所以它与 `/wallet` Credit 是同一类风险 ——
 * 标 `needsUnanchoredGate`,由调用方再过一道 §3.2 的阈值闸。本层不判阈值:
 * 阈值要读租户/平台配置,读配置就有 IO。
 */
function planAdjust(input: EhRefundInput): EhRefundOutcome {
  if (input.amountCents === null) return reject('BAD_PARAMETER', 'Adjust 缺 Amount');
  if (input.amountCents === 0n) return reject('BAD_PARAMETER', 'Adjust 的 Amount 必须非 0(对方 §2.7:< 0 或 > 0)');
  const abs = input.amountCents < 0n ? -input.amountCents : input.amountCents;
  return plan({
    deltaCents: input.amountCents,
    legs: [{ refTxRef: null, amountCents: abs, kind: 'adjust' }],
    needsUnanchoredGate: input.amountCents > 0n,
    scope: 'transaction',
  });
}

export interface EhResettleInput {
  /** 对方 Win 回调的 `Amount` 折成的分,**正数**(新的派彩额)。 */
  amountCents: bigint;
  /** 对方 `RefundPreviousWin`。 */
  refundPreviousWin: boolean;
  rows: readonly EhRoundRow[];
}

/**
 * Win Type 3 Resettle(对方 §2.6 / §2.7 Explainer)。
 *
 * `RefundPreviousWin=true` → **同一事务内**先收回该局上一笔尚未收回的 WIN,再派新彩。
 * 分两笔发的话,中间那一刻玩家余额是虚高的,而对方随时可能来查余额。
 *
 * 「上一笔 WIN」= 该局**最后一条**还有未收回额的 WIN 行 —— 一局可以结算多次
 * (win → resettle → resettle),要收的永远是当前生效的那一笔。
 * 找不到可收的(例如刚被 Unsettle 收干净了,即对方 §2.7「Unsettle before settle」流)
 * **不是错误**:没有前一笔要退,直接派新彩。
 */
export function planEhResettle(input: EhResettleInput): EhRefundOutcome {
  if (input.amountCents < 0n) return reject('BAD_PARAMETER', `Resettle 的 Amount 不能为负,实收 ${input.amountCents} 分`);
  // **局内必须有下注**(2026-09-15,T01 · 盘点 #2,PO 拍板)。重新结算是往玩家账户里打钱的方向,
  // 而它不过无锚入账的阈值闸 —— 那道闸的理由是「没有前置下注」,这里用「必须有前置下注」把同一件事挡在门外。
  // 判据是「这一局有没有 BET 行」,**不看它有没有被退过**:取消整局 → 重开局 → 重新结算那条正常路径上,
  // 原始 BET 行一直都在。
  if (!input.rows.some((r) => r.type === 'BET')) {
    return reject('NO_BET', '这一局在我方库里一笔下注都没有,不受理重新结算(没有注,就说不清这笔彩金从哪来)');
  }

  const legs: EhRefundLeg[] = [];
  let delta = 0n;
  if (input.refundPreviousWin) {
    const prev = [...input.rows].reverse().find((r) => r.type === 'WIN' && remainingOf(r) > 0n);
    if (prev) {
      const left = remainingOf(prev);
      legs.push({ refTxRef: prev.txRef, amountCents: left, kind: 'clawbackWin' });
      delta -= left;
    }
  }
  if (input.amountCents > 0n) {
    legs.push({ refTxRef: null, amountCents: input.amountCents, kind: 'payWin' });
    delta += input.amountCents;
  }
  return plan({ deltaCents: delta, legs, needsUnanchoredGate: false, scope: 'round' });
}

export interface EhReopenInput {
  /** 对方 `RestorePrevWin`(§2.12:它决定这一局重开要退多少钱)。 */
  restorePrevWin: boolean;
  rows: readonly EhRoundRow[];
}

/**
 * `/reopenround` Type 18(对方 §2.12)。重开一个**已退款**的局。
 *
 * 「重开」= 把取消那一步反过来:重新扣该局本金;`RestorePrevWin=true` 时把收回的派彩再派回去。
 * 所以它动的是**已冲抵的那部分**(`refundedCents`),不是原始金额 —— 一局若只被部分冲抵,
 * 重开也只恢复那一部分。
 *
 * **必须先有「已取消」的锚**:没有任何 BET 被退过 = 这一局没被取消过,
 * 此时重开等于凭空扣一笔本金。拒 `NOT_CANCELLED`。
 */
export function planEhReopenRound(input: EhReopenInput): EhRefundOutcome {
  const legs: EhRefundLeg[] = [];
  let delta = 0n;
  let anchored = false;
  for (const row of input.rows) {
    if (row.refundedCents <= 0n) continue;
    if (row.type === 'BET') {
      anchored = true;
      legs.push({ refTxRef: row.txRef, amountCents: row.refundedCents, kind: 'redeductBet' });
      delta -= row.refundedCents;
    } else if (row.type === 'WIN' && input.restorePrevWin) {
      legs.push({ refTxRef: row.txRef, amountCents: row.refundedCents, kind: 'restoreWin' });
      delta += row.refundedCents;
    }
  }
  if (!anchored) return reject('NOT_CANCELLED', '该局没有被退款过的下注,不能重开(对方 §2.12 只对已退款的局重开)');
  return plan({ deltaCents: delta, legs, needsUnanchoredGate: false, scope: 'round' });
}
