import type { RateLine } from '@/lib/referralRateDisplaySpec';

/**
 * 推广页接口(`GET /api/account/referrals`)回给页面的形状。
 *
 * **抽出来的唯一理由是它有两个消费方**:桌面那一版(`ReferralClient`)与手机那一版
 * (`ReferralMobile`)。各写一份 interface 的形态是「接口加了个字段,只有一端读得到」,
 * 而 typecheck 不会响 —— 两边各自都自洽。纯类型、无 IO,两端都能 import。
 */
export interface ReferralInvitee {
  /** React key 与翻页游标用;用户名是脱敏后的,可能重复。 */
  id: string;
  username: string; // 服务端已脱敏
  joinedAt: string;
  wageredUsd: string;
  /**
   * 是不是**有效邀请**(充值与有效投注两道门槛都过)。
   * 判据与里程碑数人头共用同一个 SQL 片段(`referrals.effectiveInviteeIds`)——
   * 各算一遍的形态是「里程碑说有效 12 人,列表里只数得出 9 个打勾」。
   * ⚠️ 不许拿 `wageredUsd > 0` 当近似:只看投注会把「投了一点但没充值」的人错标成有效。
   */
  effective: boolean;
}

export interface ReferralEarningTotal { currency: string; total: string }

/** 佣金明细一天一行(2026-09-17 新规则按天结算),点开看各游戏大类。 */
export interface ReferralDailyEarningView {
  dateKey: string;
  amount: string;
  /**
   * 当天下线的净有效投注合计(设计稿「下线有效投注」那一行)。
   * 读的是 `ReferralDailyEarning.turnoverCents` —— **与计佣用的是同一张表的同一个字段**,
   * 页面不另算。另算一遍的形态是「页面说投注 $2,000、佣金却按 $1,800 算」,那是分佣纠纷。
   */
  turnoverUsd: string;
  byCategory: { key: string; label: string; amount: string }[];
}

export interface ReferralMilestoneView { invites: number; reward: string; awarded: boolean }

/** 推广计划此刻在哪一档(`referralConfig.referralProgramState`)。 */
export type ReferralProgramStateView = 'on' | 'off' | 'unconfigured';

export interface ReferralView {
  programState: ReferralProgramStateView;
  referralCode: string;
  /** 新规则生效了没有。`adjusting` = 运营还没保存新比例,不列比例、不产生新佣金。 */
  ruleState: 'active' | 'adjusting';
  levelCount: number;
  boostActive: boolean;
  ratesByCategory: RateLine[];
  /** 与所属大类不同的场馆。 */
  venueRates: RateLine[];
  minClaim: string;
  pending: { currency: string; amount: string }[];
  claimable: boolean;
  pendingUsd: string;
  /** 欠平台的佣金(正数=欠多少)。冲正时佣金已领走会产生这个状态。 */
  owedUsd: string;
  effectiveInvites: number;
  milestones: ReferralMilestoneView[];
  /** 里程碑打码倍数。>0 = 发的是需打码、到期会过期的奖金,文案必须跟着它走。 */
  milestoneWagering: number;
  /** 里程碑锁定奖金的有效期(天),租户可配。**不许在页面里写死** —— 运营改成 7 天而玩家页仍写 30 天,
   *  第 8 天奖金被没收时玩家手里有截图(盘点 #4)。 */
  milestoneExpiryDays: number;
  total: number;
  referrals: ReferralInvitee[];
  /** 还有下一页就给游标,没有就是 null(盘点 #6:两张表都能翻到底)。 */
  referralsNext: string | null;
  earningsTotals: ReferralEarningTotal[];
  /** 本月佣金合计(租户时区的自然月)。 */
  monthUsd: string;
  /** 昨日佣金合计(租户时区的自然日)。**不是明细第一行** —— 那一行是「最近有佣金的一天」,
   *  昨天没佣金时它是前天甚至上周,而标签写着「昨日」。 */
  yesterdayUsd: string;
  earnings: ReferralDailyEarningView[];
  earningsNext: string | null;
}
