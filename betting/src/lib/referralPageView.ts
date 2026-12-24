import type { RateLine } from './referralRateDisplaySpec';

// 推广页的显示口径(纯模块,无 IO)。旧站 `(member)/referral/` 两端与新版 `/v2/agency` 共用。

/** 每一级是谁。层数最多三级(`MAX_REFERRAL_LEVELS`)。 */
export const REFERRAL_LEVEL_WHO = ['你邀请的好友', '好友邀请的人', '再往下一层'] as const;

/** 比例表画几级:取各行里最多的,1~3。 */
export function referralLevelCount(categories: readonly RateLine[], venues: readonly RateLine[]): number {
  return Math.min(3, Math.max(1, ...categories.map((c) => c.levels.length), ...venues.map((v) => v.levels.length)));
}

/** 推广链接:指向旧站注册页(PRD v2-features 定,不改)。 */
export const referralLinkOf = (origin: string, code: string): string => `${origin}/register?ref=${code}`;

// 下面几句旧站组件里也各写着一份:那边的原文被源码守卫逐字钉着(`referralProgram` · `referralDailyWiring`),没有搬走;
// 两边一字不差由 `test/v2VipAgency.test.ts` 对拍。
export const REFERRAL_OFF_TITLE = '本站暂未开放推广返佣';
export const REFERRAL_OFF_TEXT = '目前邀请好友注册不会产生佣金。开放后,这里会显示你的推广链接与收益。';
export const REFERRAL_PAUSED_TEXT = '推广返佣已暂停:好友下注不再产生新的佣金,里程碑奖金也暂停发放。已经算出来的佣金不受影响,满门槛照常领取。';
export const REFERRAL_ADJUSTING_TEXT = '推广佣金规则调整中,暂不产生新的佣金;已经算出来的佣金可照常领取。';
export const REFERRAL_OWED_TEXT = '之前有下线的注单被撤销,那部分佣金你已经领走了。新产生的佣金会先抵扣这笔,抵完后重新开始累计。';
