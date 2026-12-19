import 'server-only';
import type { Prisma, Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { wageringFor, type RuleSpec } from './promoRules';
import { promoWagerScope } from './gamePlane';
import { assertCapsInTx } from './promoCaps';
import type { CapSpec } from './promoCapSpec';
import { grantLockedBonus, creditCash, grantRateBoost, keys } from './rewards';
import { createBoostInTx } from './promoBoost';
import { createHoldsInTx } from './promoWithdrawalHolds';
import { ACCOUNT_CURRENCY } from './money';
import type { BudgetRef } from './rewardBudget';
import { PromoApplicationError } from './promoApplicationErrors';

/**
 * **周期结算类活动「发一笔」的唯一实现**(批 3,PRD 2026-09-18 §3.3C)。
 *
 * ── 为什么它从执行器里搬出来 ────────────────────────────────────────────────
 * 本批给周期结算类活动加了「发放前人工审核」:钱算出来之后先落一张 `PromoApplication`,
 * 运营批准、另一个人过审批闸之后**才真的发**。于是同一段发钱代码有了**两个**调用点
 * (定时结算 / 审批通过后)。
 *
 * 各写一份的形态是:两条路发出去的钱账本形状不一样、幂等锚不一样、出款义务少建一条 ——
 * 而每一处单看都对,报表口径当场分叉且不报错(合入清单第 6 条:两套并存的面)。
 * 所以这里是**只搬不抄**:原文逐行从 `promoSweepExecutor` 搬来,两个调用点共用。
 *
 * ⚠️ **仍有三份同形的兄弟没有并进来**(`promoExecutor` 的两处 + `promoInvocationExecutor`)。
 * 那是充值 / 投注 / 手动发放三条路,本批**明确不动**(PO 2026-09-18 选「只覆盖周期结算类」)——
 * 而正因为它们没并进来,`promoRules` 的 superRefine 把 `review` 只放行给 sweep:
 * 放行别的触发 = 运营勾了审核而那条路根本不读这个键 = 钱照发、审核形同虚设。
 * **要放开审核的覆盖面,必须先把那三份并进这里,两件事同批。**
 *
 * ── 幂等 ────────────────────────────────────────────────────────────────────
 * 锚不变:`keys.promo(ruleId, sourceRef)`,`sourceRef = \`${periodKey}:${userId}\``。
 * **本批不新建发钱锚** —— 所以同一期即使落了两张申请单、都被批准,也只会发一笔。
 */

export interface SweepGrantInput {
  tenantId: string;
  /** 打码贡献范围要按租户当前 gamePlane 做**发放时快照**。取不到就不传范围(与搬来之前一致)。 */
  tenant: Tenant | null;
  rule: {
    id: string;
    displayName: string;
    version: number;
    contentHash: string;
    sourceCampaignId: string | null;
  };
  spec: RuleSpec;
  /** `spec.actions[0]` —— 一条规则只能有一个奖励动作(promoRules superRefine 钉着)。 */
  action: RuleSpec['actions'][number];
  userId: string;
  amountCents: bigint;
  basisCents: bigint;
  /** `${periodKey}:${userId}` —— 与幂等键、假 BonusGrant 的 sourceRef 同一个串。 */
  sourceRef: string;
  periodKey: string;
  /** 本期结束时刻(`batch.end`)。写进 sourceMeta 的 `occurredAt`。 */
  occurredAt: Date;
  riskBand: string | null;
  caps: CapSpec | null;
  offsetMin: number;
  budgetRef: BudgetRef;
}

/**
 * 发一笔。返回 `null` = 组级幂等命中(本期本人已经发过),调用方按「去重」计数。
 *
 * **不吞异常**:预算不足(`RewardBudgetError`)、总量闸(`PromoCapError`)照旧往上抛 ——
 * 两个调用点对它们的处理不同(定时结算逐人隔离并计数;审批通过后要把原因写回申请单给人看)。
 */
export async function grantSweepAward(input: SweepGrantInput): Promise<{ granted: boolean } | null> {
  const {
    tenantId, tenant, rule, spec, action, userId, amountCents, basisCents,
    sourceRef, periodKey, occurredAt, riskBand, caps, offsetMin, budgetRef,
  } = input;
  if (spec.trigger.kind !== 'sweep') {
    // 结构上到不了(两个调用点都先判过);真到了说明 spec 与列不自洽 —— 宁可报错,不许按一个猜出来的周期发钱。
    // **不许抛裸 `Error`**:裸 Error 会被接口层当成未预期异常 → 500 +「服务器错误」,
    // 真实原因被吞掉,还把正常拒绝灌进监控面的服务器错误率(`bareThrowBaseline` 守的就是这个)。
    throw new PromoApplicationError('这条活动不是周期结算类,发放已停止 —— 配置与发放路径不自洽');
  }
  const idempotencyKey = keys.promo(rule.id, sourceRef);
  const common = {
    tenantId, userId, amountCents,
    idempotencyKey, budgetRef, sourceType: 'promo',
    ruleRef: { ruleId: rule.id, version: rule.version },
    riskBand,
    sourceMeta: {
      ruleId: rule.id, ruleVersion: rule.version, ruleContentHash: rule.contentHash,
      sourceCampaignId: rule.sourceCampaignId, periodKey,
      eventInput: { basisCents: basisCents.toString(), period: spec.trigger.period, occurredAt: occurredAt.toISOString() },
    },
    journalMeta: { promoRule: rule.displayName },
  } as const;

  return prisma.$transaction(async (tx) => {

    // **总量闸第一行**(批 3,D-18;锁序见 promoCaps 文件头)。
    await assertCapsInTx(tx, {
      tenantId, ruleId: rule.id, userId,
      caps, offsetMin, amountCents,
    });
    // (退役批次2)开关的锁内复检已随 rollback 一起删除 —— FOR SHARE 的对家不在了。

    // 组级幂等(pre-grant):本期本人是否已有该活动的发放(旧路径或 L3 已发)。
    // 两侧的 CASH 档都写假 BonusGrant(见下),所以这把检查对现金档**双向**有效;
    // L3 自身重跑另有原语级键兜底。
    if (rule.sourceCampaignId) {
      const already = await tx.bonusGrant.findFirst({
        where: { tenantId, userId, campaignId: rule.sourceCampaignId, sourceRef },
        select: { id: true },
      });
      if (already) return null;
    }
    // 加成额度(批 4b):不发钱,所以不建出款义务(没有钱可挡),
    // 但**预算照占** —— 额度就是这条活动最坏要掏多少(PO 拍板)。
    if (action.type === 'grantRateBoost') {
      const r0 = await grantRateBoost(tx, { ...common, reason: 'bonus_grant' });
      if (r0.granted) {
        await createBoostInTx(tx, {
          tenantId, userId, ruleId: rule.id, ruleName: rule.displayName,
          grantKey: idempotencyKey, kind: action.params.boostKind,
          boostBps: action.params.boostBps, quotaCents: amountCents, days: action.params.boostDays,
        });
      }
      return r0;
    }
    if (action.type === 'grantLockedBonus') {
      const locked = await grantLockedBonus(tx, {
        ...common, reason: 'bonus_grant',
        wageringRequiredCents: wageringFor(action.params, amountCents, basisCents),
        expiryDays: action.params.expiryDays,
        maxConvertCents: action.params.maxConvertCents == null ? null : BigInt(action.params.maxConvertCents),
        // 打码贡献范围(2026-07-25 接线;此前三个执行器都没传,见 promoRules 的说明)。
        wageringGameScope: promoWagerScope(action.params.wageringScope, tenant) as Prisma.InputJsonValue | undefined,
        campaignId: rule.sourceCampaignId, sourceRef,
      });
      // 出款条件义务:**同一个事务**(见 `promoWithdrawalHolds` 文件头口径①)。
      // 周期结算没有充值上下文,基数只能是这笔奖励(`DEPOSIT_PLUS_BONUS` 已被 zod 挡)。
      if (locked.granted) {
        await createHoldsInTx(tx, {
          tenantId, userId, ruleId: rule.id, ruleName: rule.displayName,
          grantKey: idempotencyKey, bonusGrantId: locked.bonusGrantId ?? null,
          withdrawal: spec.withdrawal, basisCents: amountCents,
        });
      }
      return locked;
    }
    const cash = await creditCash.grant(tx, { ...common, reason: 'cashback' });
    if (!cash.granted) return cash;
    // 现金档同样建义务 —— **免打码现金正是最需要出款条件的那一档**:
    // 它没有奖金自己的打码要求,不加条件就是发完即可提。
    await createHoldsInTx(tx, {
      tenantId, userId, ruleId: rule.id, ruleName: rule.displayName,
      grantKey: idempotencyKey, bonusGrantId: null,
      withdrawal: spec.withdrawal, basisCents: amountCents,
    });
    // **CASH 档也必须写假 BonusGrant**(审查 #231)。此前只有 legacy 侧写,于是那道
    // 跨路径锚是**单向**的 —— 注释却声称它"对现金档同样有效"。真实后果:
    //   T1 L3 发了本期现金(只写 RewardGrant,键 `promo:{ruleId}:…`)
    //   T2 运营按 runbook「异常先回退」→ rollbackPromoRulesV2
    //   T3 下一整点 cashback-settle 走 legacy → :220 的 dup 预检查 BonusGrant → **查不到**
    //   T4 legacy 用自己的键 `cashback:{campaignId}:…` 再付一次 → 同一期返现付两遍
    // 两侧幂等键在不同命名空间,RewardGrant 唯一约束也挡不住 → 两道防线全空。
    // payoutMode=CASH 是默认值,钱直进可提现余额,且账本 postings 和仍为 0、
    // 两条 RewardGrant 各自自洽 —— 零信号。写这一行就是把锚补成双向。
    // 形态与 cashback.ts 的 CASH 分支逐字对齐(COMPLETED / wagering=0 / converted=全额)。
    // ⚠️ 这一行**被净亏 ②b 排除**(按 `sourceType='cashback'`,见 `cashback.ts` `netLossByUser`):
    // 这笔现金已由 ②a 的 `RewardGrant` 扣过一次,不排除就扣两次(X1,PRD `2026-12-19-cashback-double-deduct`)。
    // 两处是一对 —— 改这里的 `sourceType` / `status` / `ruleId` 必须回去看那条 where。
    const t = new Date();
    await tx.bonusGrant.create({
      data: {
        tenantId, userId, campaignId: rule.sourceCampaignId, currency: ACCOUNT_CURRENCY,
        // **这条假 BonusGrant 绕过了 L1 原语,所以 ruleId 要手写** —— 漏了它,
        // 免打码返现在活动 ROI 里就归不到规则上(而返现往往是成本占比最大的一档)。
        ruleId: rule.id,
        amountCents, wageringRequiredCents: 0n, convertedCents: amountCents,
        status: 'COMPLETED', sourceType: 'cashback', sourceRef,
        grantJournalId: cash.journalId!, resolveJournalId: cash.journalId!,
        expiresAt: t, completedAt: t,
      },
    });
    return cash;
  
  });
}
