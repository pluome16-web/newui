/**
 * 「这一注不算数了」要撤哪几样 —— **纯判定层**(无 IO、无 `server-only`)。
 *
 * ## 为什么有这个文件
 *
 * 2026-08-07 修「三方退款不冲返佣」时,数的是**哪几条路径**要冲,守卫也就只数路径;
 * **返水从来不在被数的那个集合里**,所以三条路径全绿,而被撤销的注照样发着返水。
 * (缺陷类 C-28 · 冲正只撤了一部分下游:要撤的下游数量 = 当初产生的副作用数量,
 * 少撤一样不报错、不影响别的、只是多发了一笔钱。)
 *
 * 所以出口不是「各自补一行」,是一张**副作用登记表** + 一个必须逐样表态的计划对象:
 * 加第五样副作用时,没填的路径**编译不过**;要跳过某一样,必须写一句理由。
 * 与 `src/lib/crossTenantSweeps.ts` 同一条规矩 —— **随手可加的白名单等于没有守卫**,
 * 所以出口是带理由的登记,不是一个裸布尔。
 *
 * 执行侧在 `roundReversal.ts`(要 prisma,带 `server-only`);判定留在这里是因为
 * `server-only` 会让 import 它的测试文件整个中止(纪律 ②ᶜ)—— 决定钱数的算术
 * 必须待在能真跑单测的地方。
 */

import { DomainError } from './domainError';

/** 一注被撤销时,当初产生过的副作用。**这张表是唯一事实源**,加一样就得每条路径表态。 */
export const REVERSAL_EFFECTS = ['wagering', 'vipXp', 'referral', 'rebate'] as const;
export type ReversalEffect = (typeof REVERSAL_EFFECTS)[number];

export const EFFECT_LABEL: Record<ReversalEffect, string> = {
  wagering: '奖金打码流水',
  vipXp: 'VIP 经验',
  referral: '推广返佣',
  rebate: '打码返水',
};

/** 「这条路径不撤这一样」的出口:理由必填,且必须说得出为什么。 */
export interface Skipped { skip: string }

export function isSkipped<T extends object>(v: T | Skipped): v is Skipped {
  return typeof (v as Skipped).skip === 'string';
}

/** 一句话都算不上的理由 —— 写这些等于没写(与 providerLandings 的 `none` 同一条)。 */
const BANNED_REASONS = ['无', '同上', 'n/a', 'N/A', '不需要', '略', '-', '暂无'];
/** 理由的最短长度。低于它的一律当没写(「不适用」三个字说不出为什么不适用)。 */
const MIN_REASON_LEN = 8;

/** 跳过理由是否说得出为什么。守卫与运行时用同一份判定(源码扫描分不出这件事)。 */
export function skipReasonOk(reason: string): boolean {
  const r = reason.trim();
  if (r.length < MIN_REASON_LEN) return false;
  return !BANNED_REASONS.includes(r);
}

export class ReversalPlanError extends DomainError {}

/**
 * 计划必须**逐样表态**:四样一个都不许缺,跳过的必须带说得出口的理由。
 *
 * 类型层已经强制「四个键都要有」(缺一个编译不过);这里管的是类型看不见的那一半 ——
 * `{ skip: '' }` / `{ skip: '无' }` 这种「填了等于没填」。
 */
export function assertPlanComplete(plan: Record<string, unknown>, where: string): void {
  for (const eff of REVERSAL_EFFECTS) {
    const v = plan[eff];
    if (v === undefined || v === null) {
      throw new ReversalPlanError(`${where}: 冲正计划没给「${EFFECT_LABEL[eff]}」表态 —— 要撤就给参数,不撤就写 { skip: '为什么' }`);
    }
    if (typeof v === 'object' && isSkipped(v as object) && !skipReasonOk((v as Skipped).skip)) {
      throw new ReversalPlanError(`${where}: 跳过「${EFFECT_LABEL[eff]}」的理由写得不成句(「${(v as Skipped).skip}」)—— 随手可加的白名单等于没有守卫`);
    }
  }
}

/** 一条返水计提锚行(冲正只看这几列)。 */
export interface RebateAnchorRow {
  grantedCents: bigint | null;
  turnoverCents: bigint | null;
  /** **冲正水位** = 已冲掉的那部分比例的分子(与调用方的分母配对),见 `rebateReverseDelta`。 */
  reversedBetCents: bigint | null;
}

export interface RebateReverseDelta {
  /** 本次要从 `RebateSettlement.rebateCents` 减掉的额(≥0)。 */
  rebateCents: bigint;
  /** 本次要从 `RebateSettlement.turnoverCents` 减掉的有效打码额(≥0)。 */
  turnoverCents: bigint;
  /** 写回锚行的新水位(= 本次的累计回滚额)。 */
  reversedBetTotalCents: bigint;
  /** 存量行(计提时还没有这几列)→ 无法精确减,调用方必须计数留痕,**不许静默跳过**。 */
  legacy: boolean;
}

/**
 * 冲正一笔实时返水要减多少。
 *
 * `ratioNum/ratioDen` = **累计已回滚额 / 原注额**(全额传 1/1)——
 * 与 `bonus.reverseWagering` 逐字同一口径,原因也一样:
 * 「目标 = 计提额 × 累计比例,再减已冲正的那一段」才幂等。传本次额的话,
 * 400 + 600 两笔部分回滚退完,返水只减掉一部分而两处代码单看都对
 * (`reverseWagering` 2026-07-29 实测复现过这个形态,这里是同一个坑的返水版)。
 *
 * **不按 `bet × 费率` 反算**(PRD D-1 选项 a):那一天要是撞上日封顶截断,
 * 反算会把玩家**别的注**的返水一起减掉。
 *
 * ## 水位为什么记「回滚额」而不是「已冲返水额」
 *
 * 返水额会被日封顶截断成 **0**(常态:玩家当天已经领满了)。水位记返水额的话,
 * 这一行的 `rebateCents` 恒为 0 → 每次部分回滚都算出「还没冲过」→
 * **有效打码额被反复减**,减到负数为止,而返水那一列一直是对的、没人看得出来。
 * 记「已冲掉多少回滚额」(即比例的分子)则两列共用同一个水位,天然同步。
 *
 * ⚠️ 同一个锚的多次调用,`ratioDen` 必须是**同一个基数**(原注额)。换了基数,
 * 水位就不再可比 —— 三条调用路径的 den 都取库内 BET 行金额,不信回调传参。
 */
export function rebateReverseDelta(
  row: RebateAnchorRow, ratioNum: bigint, ratioDen: bigint,
): RebateReverseDelta {
  const applied = row.reversedBetCents ?? 0n;
  const none: RebateReverseDelta = { rebateCents: 0n, turnoverCents: 0n, reversedBetTotalCents: applied, legacy: false };
  // 存量行:计提时这几列还不存在,减多少无从谈起。**跳过 + 留痕**,不静默。
  if (row.grantedCents === null || row.turnoverCents === null) return { ...none, legacy: true };
  if (ratioDen <= 0n || ratioNum <= 0n) return none;

  const capped = ratioNum > ratioDen ? ratioDen : ratioNum; // 回滚额不可能超过原注额;越界按全额
  if (capped <= applied) return none; // 同一笔回滚重投 / 比例没往前走 → 不二次减

  // 两列各按「新水位的目标 − 旧水位的目标」取增量。BigInt 除法向下取整(三数恒非负),
  // 目标都从同一个分母算起,所以取整误差不累积:全额回滚时 capped==den,
  // 目标恰好等于当初计提的那个数,一分不留。
  const step = (total: bigint) => (total * capped) / ratioDen - (total * applied) / ratioDen;
  return {
    rebateCents: step(row.grantedCents),
    turnoverCents: step(row.turnoverCents),
    reversedBetTotalCents: capped,
    legacy: false,
  };
}

/**
 * 营业额口径:`Σ(BET) − Σ(REFUND)`,**夹到 0**。
 *
 * 不夹的话负营业额会让费率档、日封顶累计一起算反(`promoSubscribers` 2026-08-07
 * 已经这么写了,返水日结与礼金活跃门槛一直没有 —— 于是被撤销的注照样顶门槛)。
 */
export function netTurnoverCents(betCents: bigint, refundCents: bigint): bigint {
  const net = betCents - refundCents;
  return net > 0n ? net : 0n;
}
