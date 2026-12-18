// 玩家「资金保护态」的**判定层**(纯函数、无 IO、无 `server-only`)。
//
// PRD `docs/prd/2026-09-05-elitehubz-production-readiness.md` §3.3(PO Q9=A / Q10=A)。
// 库结构在 `prisma/schema.prisma` 的 `User.fundsHoldReason / fundsHoldAt / fundsHoldBy`。
//
// ── 它是什么、不是什么 ──────────────────────────────────────────────────────
// 一档**部分冻结**:提现被拒、下注被拒(三方 deduct + 本站自研游戏 + 六合彩,后两处 2026-09-19 补),其余照常。
// 既有的三样都不合身 —— 整户封禁太重、单笔提现风控标记管不到下注、支付密码锁锁的是授权不是资金。
//
// ── 为什么判定必须只有一份 ──────────────────────────────────────────────────
// 读方有好几处(提现入口 / 各家三方 deduct / 自研与六合彩下注 / 玩家账户页 / 后台用户详情),
// 各判一遍的形态是「后台显示已解除,而提现还在被拒」—— 两边代码单看都对。

export type FundsHoldReason = 'negative_balance' | 'unanchored_credit';

/** 平台默认负余额阈值(−$100)。与 `PROVIDER_FIELDS.elitehubz.negativeBalanceThreshold` 同源。 */
export const DEFAULT_NEGATIVE_BALANCE_THRESHOLD_CENTS = -10_000n;

export type FundsHoldEvent =
  /** 任何入账落账之后(充值 / 派彩 / 退款)。**只有它能触发自动解除。** */
  | 'credit'
  /** 任何扣款落账之后(下注 / 收回派彩 / 提现冻结)。 */
  | 'debit'
  /** 无锚入账超阈(见 `unanchoredCreditSpec`)。 */
  | 'unanchoredCreditOverLimit';

export interface FundsHoldInput {
  /** 事件**落账之后**的余额,有符号,分。 */
  balanceCents: bigint;
  /** 已取值的负余额阈值(≤ 0,分)。见 `effectiveProviderLimits`。 */
  negativeBalanceThresholdCents: bigint;
  /** 玩家当前的 `fundsHoldReason`。**存量玩家为 null = 无保护态**,这是对的初值。 */
  currentReason: FundsHoldReason | null;
  event: FundsHoldEvent;
}

export interface FundsHoldVerdict {
  next: 'enter' | 'clear' | 'unchanged';
  /** `next==='enter'` 时是要写进库的原因;其余为 undefined。 */
  reason?: FundsHoldReason;
}

/**
 * 该不该进/出资金保护态。
 *
 * 判定**按先命中先返回**排(照 `integrationState` 的写法),顺序本身承重:
 *
 * 1. **无锚入账超阈 → 进 `unanchored_credit`**,而且**盖过** `negative_balance`。
 *    两个原因的解除方式不同(前者只人工、后者充值抵平即自动解除)——
 *    留成 `negative_balance` 的话,玩家充一笔钱就把「无锚入账要人工看」这件事冲掉了,
 *    而没有任何东西会报错。取严的那一档。
 * 2. **余额跌破阈值 → 进 `negative_balance`**。要求余额**真的为负**,不只是 ≤ 阈值:
 *    阈值配成 0 时「≤ 0」会把余额恰好为 0 的正常玩家(新号、刚提完款)全挂上保护态。
 *    配 0 的本意是「任何负余额都进保护」,不是「零余额也算」。
 * 3. **入账后余额回到 ≥ 0 且当前原因是 `negative_balance` → 解除**。只认入账事件:
 *    扣款不可能让余额从负变正,拿扣款去判解除只会在读到陈旧余额时误解除。
 * 4. 其余不变 —— 含 `unanchored_credit` **永不自动解除**(PRD §3.3,只人工)。
 */
export function evaluateFundsHold(input: FundsHoldInput): FundsHoldVerdict {
  if (input.event === 'unanchoredCreditOverLimit') {
    return input.currentReason === 'unanchored_credit'
      ? { next: 'unchanged' }
      : { next: 'enter', reason: 'unanchored_credit' };
  }

  if (
    input.currentReason === null
    && input.balanceCents < 0n
    && input.balanceCents <= input.negativeBalanceThresholdCents
  ) {
    return { next: 'enter', reason: 'negative_balance' };
  }

  if (input.event === 'credit' && input.currentReason === 'negative_balance' && input.balanceCents >= 0n) {
    return { next: 'clear' };
  }

  return { next: 'unchanged' };
}
