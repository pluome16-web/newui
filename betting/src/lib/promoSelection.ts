// 充值活动的**选择逻辑** —— 纯函数,无 IO、无 Prisma 依赖,可直接单测。
//
// 从 campaigns.ts 的 applyDepositBonus 抽出:营销体系重构(PRD 2026-07-19-promo-engine)
// **阶段 2a 的第一步**(plan §10 施工顺序 A1)。金额公式在阶段 0 已抽进 promoFormulas.ts,
// 选择逻辑一直没有 —— 而 §3.6 的三层等价验证里,第 1 层(纯函数)与第 2 层(顺序)
// 恰恰都要对着它断言。没有这个文件,2a 的 L3 规则选择器无从证明与旧路径等价。
//
// ── 这里固化的最重要一条事实(plan §10 P0-1)────────────────────────────────
// PRD §3.4a 把 exclusivity 写成「同 group 内按 priority **命中第一条即停**」。
// 但真实语义是「第一条**发得出来的**」—— 时间窗、最低额、首充、已发过、金额=0、
// **以及预算不足**,全部是 `continue`(换下一条活动),只有真正产生发放才终止遍历。
//
// 差别在预算边界上会变成钱:若 L3 实现成「取 priority 最高的匹配规则 → 执行」,一条
// **预算耗尽**的高优先级活动会吞掉同组所有低优先级活动 —— 玩家从「拿到次优活动的奖金」
// 变成「什么都没有」,静默。故本函数返回**有序的 viable 列表**而不是单个 winner。
//
// ── 为什么返回列表而不是一个 ────────────────────────────────────────────────
// 调用方发 `viable[0]`;仅当事务内的并发复检发现「这个活动刚被另一笔充值发过」时,
// 才落到 `viable[1]`。选择是纯的、可断言的;写入仍在锁下自证(#171 的 advisory lock)。

import { depositBonusCents, wageringRequiredCents, type DepositBonusTerms, type WageringTerms } from './promoFormulas';

/** 一条候选活动被跳过的原因。带上它,「为什么一条都没发」才是可断言、可观测的。 */
export type SkipReason =
  | 'not-started' // 活动尚未开始(asOf < startsAt)
  | 'ended' // 活动已结束(asOf > endsAt)
  | 'below-min' // 充值额未达活动门槛
  | 'not-account-first' // ACCOUNT_FIRST 但这不是该玩家首笔已入账充值
  | 'already-granted' // 该玩家在本活动下已有发放(ACCOUNT_FIRST / CAMPAIGN_FIRST 去重)
  | 'zero-amount' // 公式算出 0(无命中档位 / 0% / FIRST_N 超出 ladder 长度)
  | 'budget-exhausted'; // 活动预算不足以覆盖本次发放 —— **注意这是 continue,不是终止**

/** 选择器需要的候选活动字段(Campaign 行的子集 + 一个查好的标志)。 */
export interface DepositCandidate extends DepositBonusTerms, WageringTerms {
  id: string;
  startsAt: Date | null;
  endsAt: Date | null;
  minDepositCents: bigint | null;
  budgetCents: bigint | null;
  grantedCents: bigint;
  /** 该玩家在本活动下**是否已有发放**。唯一需要 IO 的输入,由调用方一次查好传入
   *  —— 只对 ACCOUNT_FIRST / CAMPAIGN_FIRST 生效;EVERY / FIRST_N 按笔发,
   *  由 `@@unique(campaignId, sourceRef)` 去重,不看这个标志。 */
  hasPriorGrant: boolean;
}

export interface DepositSelection {
  campaignId: string;
  amountCents: bigint;
  wageringRequiredCents: bigint;
}

export interface DepositSelectionResult {
  /** 可发放的活动,**按候选顺序**(= priority;现实现为 `createdAt desc`)。 */
  viable: DepositSelection[];
  skipped: Array<{ campaignId: string; reason: SkipReason }>;
}

/** ACCOUNT_FIRST / CAMPAIGN_FIRST 每人每活动只发一次;EVERY / FIRST_N 按笔发。 */
export function grantsOncePerUser(scope: DepositBonusTerms['depositScope']): boolean {
  return scope !== 'EVERY' && scope !== 'FIRST_N';
}

export function selectDepositCampaigns(input: {
  /** 已按 priority 排序的候选(现实现 = 同租户 DEPOSIT + ACTIVE,`createdAt desc`)。 */
  candidates: DepositCandidate[];
  depositCents: bigint;
  /** 该玩家第几笔已入账充值(1-based,含本笔)。首充判定与 FIRST_N 档位都取自它(#171)。 */
  depositIndex: number;
  /** 权威业务时间(P7):补漏的旧充值按**当时**判活动时间窗,不按补漏时刻。 */
  asOf: Date;
}): DepositSelectionResult {
  const { candidates, depositCents, depositIndex, asOf } = input;
  const viable: DepositSelection[] = [];
  const skipped: DepositSelectionResult['skipped'] = [];
  const skip = (id: string, reason: SkipReason) => { skipped.push({ campaignId: id, reason }); };

  const isAccountFirst = depositIndex <= 1;

  for (const c of candidates) {
    if (c.startsAt && c.startsAt > asOf) { skip(c.id, 'not-started'); continue; }
    if (c.endsAt && c.endsAt < asOf) { skip(c.id, 'ended'); continue; }
    if (c.minDepositCents != null && depositCents < c.minDepositCents) { skip(c.id, 'below-min'); continue; }
    if (c.depositScope === 'ACCOUNT_FIRST' && !isAccountFirst) { skip(c.id, 'not-account-first'); continue; }
    if (grantsOncePerUser(c.depositScope) && c.hasPriorGrant) { skip(c.id, 'already-granted'); continue; }

    const amountCents = depositBonusCents(c, depositCents, depositIndex);
    if (amountCents <= 0n) { skip(c.id, 'zero-amount'); continue; }
    // ⚠️ continue,**不是 break**。见文件头 P0-1:预算耗尽的高优先级活动不得吞掉后面的。
    if (c.budgetCents != null && c.grantedCents + amountCents > c.budgetCents) { skip(c.id, 'budget-exhausted'); continue; }

    viable.push({
      campaignId: c.id,
      amountCents,
      wageringRequiredCents: wageringRequiredCents(c, amountCents, depositCents),
    });
  }

  return { viable, skipped };
}
