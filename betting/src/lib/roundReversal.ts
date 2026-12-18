import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { reverseWagering } from './bonus';
import { reverseVipXpInTx } from './vipXp';
import { reverseReferralForRound } from './referrals';
import { reverseRebateForAnchors, type RebateReversalResult } from './rebateAccrual';
import { AnalyticsEvents } from './analyticsEvents';
import {
  REVERSAL_EFFECTS, EFFECT_LABEL, assertPlanComplete, isSkipped,
  type ReversalEffect, type Skipped,
} from './roundReversalSpec';

/**
 * 「这一注不算数了」的**唯一冲正入口**(2026-09-04,盘点 #1)。
 *
 * 三条现存路径(cryptogame 回滚 / cryptogame 孤儿自愈 / 六合彩整期冲正)一律只调它,
 * 将来的第 N 家同样 —— 路径数以 `test/providerLandings.ts` 的 `refund` 登记为准,
 * 别在这里手抄。
 *
 * **为什么是共用件而不是各自补一行**:2026-08-07 那轮修的是「哪几条**路径**要冲」,
 * 守卫也就只数路径;返水从来不在被数的集合里,所以三条路径全绿而返水一直在多发。
 * 收成一个件之后,「少撤一样」在结构上写不出来:计划对象要求四样**逐样表态**,
 * 缺一样编译不过,跳过一样必须写理由(判定在 `roundReversalSpec.ts`,那边有单测)。
 *
 * ## 逐样独立,一样失败不打断其余
 *
 * 冲正是**对方已经认定的事实**(钱已经退了),不能因为我方某一步失败就整体回滚。
 * 但 **Postgres 里裸 try/catch 做不到这件事** —— 事务内任何一条语句报错就把整个事务
 * 置为 aborted,后面每条语句都直接 25P02,catch 住只是把错误换了个形状,
 * 看起来隔离了、实际全军覆没。所以这里用 **SAVEPOINT**:每样一个存点,
 * 失败就回到存点继续下一样。这是「独立 try」在事务里唯一成立的写法。
 *
 * 失败不静默:计数 + 首例错误,并由调用侧收口写 `reversal.anomaly`。
 */

type Tx = Prisma.TransactionClient;

export interface WageringReversal {
  /** 打码推进锚。六合彩一个玩家可能有多条(按 用户×玩法 推进)。 */
  refKeys: string[];
  /** **累计已回滚额 / 原注额**(全额不传 = 1/1)。传本次额会漏冲,见 `reverseWagering`。 */
  ratioNum?: bigint;
  ratioDen?: bigint;
}
export interface VipXpReversal { deltaCents: bigint }
export interface ReferralReversal {
  /** 旧逐局佣金的整局锚(只作用于 2026-09-17 切换前的旧行;没有局号时传空数组)。 */
  roundAnchors: string[];
  /** 原注归属的那一天(租户时区)。新规则按天结算:这一天这位玩家作为下线已经结过佣金
   *  → 这笔退款迟到了,不追回(PO 5A),只计数留痕。**不借用返水那边的 dateKey** ——
   *  返水被跳过的路径上拿不到它(PRD §3.3)。 */
  dateKey: string;
}
export interface RebateReversal {
  /** 返水计提锚(`RebateAccrualLog.anchor`),与打码锚同源但语义独立。 */
  anchors: string[];
  /** 原注归属的那一天(租户时区)。只用于判「这笔回滚是不是迟到了」,不用于定位计提行。 */
  dateKey: string;
  ratioNum?: bigint;
  ratioDen?: bigint;
}

/** 四样**都要表态**。少一个键编译不过;不撤的写 `{ skip: '为什么' }`。 */
export interface ReversalPlan {
  tenantId: string;
  userId: string;
  /** 落进流水的原因串(`cg_rollback` / `cg_orphan_refund` / `lottery_reverse`)。 */
  reason: string;
  wagering: WageringReversal | Skipped;
  vipXp: VipXpReversal | Skipped;
  referral: ReferralReversal | Skipped;
  rebate: RebateReversal | Skipped;
}

export interface ReversalOutcome {
  /** 奖金已转真金、退不回来的打码额 —— >0 时调用方必须告警(risk.bonus_leak)。 */
  wageringLeakCents: bigint;
  referralReversedCents: bigint;
  /** 新规则:这位玩家这一天作为下线已经结过佣金(有金额 > 0 的行),这笔退款不追回的次数。 */
  referralLateAfterDailySettle: number;
  rebate: RebateReversalResult;
  /** 哪几样失败了(已留痕,不打断其余)。 */
  failed: Array<{ effect: ReversalEffect; message: string }>;
}

// 存点名由**登记表的键**拼,不是外部输入;仍然过一次白名单,免得将来有人往
// REVERSAL_EFFECTS 里塞一个带引号的键(那会是一条注入)。
const SP = (eff: ReversalEffect) => {
  if (!/^[a-zA-Z]+$/.test(eff)) throw new Error(`副作用键只许字母:${eff}`);
  return `rev_${eff}`;
};

export async function reverseRoundEffects(tx: Tx, plan: ReversalPlan): Promise<ReversalOutcome> {
  assertPlanComplete(plan as unknown as Record<string, unknown>, `reverseRoundEffects(${plan.reason})`);
  const out: ReversalOutcome = {
    wageringLeakCents: 0n,
    referralReversedCents: 0n,
    referralLateAfterDailySettle: 0,
    rebate: { anchors: 0, hit: 0, reversedCents: 0n, turnoverCents: 0n, legacySkipped: 0, lateAfterDailySettle: 0, noAccrual: 0 },
    failed: [],
  };

  const RUN: Record<ReversalEffect, () => Promise<void>> = {
    // ① 奖金打码流水。锚与推进时逐字一致,否则一条也退不掉 —— 而退不掉是静默的。
    wagering: async () => {
      const s = plan.wagering as WageringReversal;
      for (const refKey of s.refKeys) {
        const rev = await reverseWagering(tx, {
          tenantId: plan.tenantId, userId: plan.userId, refKey,
          ratioNum: s.ratioNum, ratioDen: s.ratioDen, reason: plan.reason,
        });
        out.wageringLeakCents += rev.unrecoverableCents;
      }
    },
    // ② VIP 经验。**不要拿 addVipXpInTx 传负值**(它 <=0 直接 return,静默吞掉)。
    vipXp: async () => {
      await reverseVipXpInTx(tx, plan.userId, (plan.vipXp as VipXpReversal).deltaCents);
    },
    // ③ 推广返佣。旧逐局佣金按整局冲(只剩切换前的旧行);新按天佣金结算后不追回,只计数(PO 5A)。
    referral: async () => {
      const s = plan.referral as ReferralReversal;
      for (const anchor of s.roundAnchors) {
        const r = await reverseReferralForRound(tx, plan.tenantId, anchor);
        out.referralReversedCents += r.reversedCents;
      }
      const settled = await tx.referralDailyEarning.count({
        where: { tenantId: plan.tenantId, refereeId: plan.userId, dateKey: s.dateKey, amountCents: { gt: 0n } },
      });
      if (settled > 0) out.referralLateAfterDailySettle += 1;
    },
    // ④ 打码返水(2026-09-04 新增的那一样 —— 此前三条路径一条都没冲)。
    //    **不触账本**:返水是账本外应计(领取时才入账),这里只改计数器。
    rebate: async () => {
      const s = plan.rebate as RebateReversal;
      const r = await reverseRebateForAnchors(tx, {
        tenantId: plan.tenantId, userId: plan.userId, anchors: s.anchors, dateKey: s.dateKey,
        ratioNum: s.ratioNum, ratioDen: s.ratioDen,
      });
      out.rebate.anchors += r.anchors; out.rebate.hit += r.hit;
      out.rebate.reversedCents += r.reversedCents; out.rebate.turnoverCents += r.turnoverCents;
      out.rebate.legacySkipped += r.legacySkipped;
      out.rebate.lateAfterDailySettle += r.lateAfterDailySettle;
      out.rebate.noAccrual += r.noAccrual;
    },
  };

  for (const eff of REVERSAL_EFFECTS) {
    const spec = plan[eff];
    if (isSkipped(spec)) continue; // 理由已在 assertPlanComplete 里判过成不成句
    const sp = SP(eff);
    await tx.$executeRawUnsafe(`SAVEPOINT ${sp}`);
    try {
      await RUN[eff]();
      await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${sp}`);
    } catch (e) {
      // 回到存点:这一样没做成,但事务没被判死,后面几样照跑。
      await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${sp}`);
      out.failed.push({ effect: eff, message: `${EFFECT_LABEL[eff]}:${e instanceof Error ? e.message : String(e)}` });
    }
  }
  return out;
}

/**
 * 把一次冲正里「没做成 / 追不回」的部分写成留痕事件。
 *
 * **事务外调用、用 base client**(与 `reward.budget.blocked` 同一形态):留痕必须
 * 熬得过调用方事务的回滚 —— 回滚掉的那次冲正恰恰是最需要有人看见的一次。
 *
 * 接受项(PRD D-5,PO 2026-09-04 明写接受):日结跑完之后才到达的回滚,那部分
 * 返水**不追**。接受的是「不追」,不是「看不见」—— 所以它必须变成一个数。
 */
export async function noteReversalAnomaly(
  tenantId: string, source: string, out: ReversalOutcome,
): Promise<void> {
  const r = out.rebate;
  if (out.failed.length === 0 && r.legacySkipped === 0 && r.lateAfterDailySettle === 0 && out.referralLateAfterDailySettle === 0) return;
  await AnalyticsEvents.roundReversalAnomaly(prisma, {
    tenantId, source,
    effectFailures: out.failed.length,
    firstError: out.failed[0]?.message ?? null,
    rebateLegacySkipped: r.legacySkipped,
    rebateLateAfterDailySettle: r.lateAfterDailySettle,
    referralLateAfterDailySettle: out.referralLateAfterDailySettle,
  }).catch(() => { /* 留痕尽力而为:它自己失败不能反过来影响已落定的冲正 */ });
}
