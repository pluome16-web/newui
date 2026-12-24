import { vipBenefitRows, type VipBenefitTier } from './playerRewardsSpec';

// VIP 中心「各等级权益」的口径(纯模块,无 IO)。旧站 `(promo)/vip/VipCenter.tsx` 与新版 `/v2/vip` 共用,页面只管外观。

/** `/api/vip` 里等级权益用得到的那几样(金额是整数串)。 */
type TierMoney = VipBenefitTier & { level: number; levelUpCents: string; weeklyCents: string; monthlyCents: string; birthdayCents: string };
type StipendSwitches = { weeklyEnabled: boolean; monthlyEnabled: boolean; birthdayMinSetDays: number };

export const VIP_OFF_TITLE = 'VIP 俱乐部暂未开放';
export const VIP_OFF_TEXT = '当前站点没有开放 VIP 升级与权益，开放后会在这里显示等级和礼金。';
export const NO_VIP_REWARDS = '暂无礼金记录';

/** 一级的「总奖金」:升级 + 生日,加上本站开着的那几档周期礼金。 */
export function tierRewardTotal(tier: TierMoney, view: { stipend: StipendSwitches }): bigint {
  return BigInt(tier.levelUpCents)
    + (view.stipend.weeklyEnabled ? BigInt(tier.weeklyCents) : 0n)
    + (view.stipend.monthlyEnabled ? BigInt(tier.monthlyCents) : 0n)
    + BigInt(tier.birthdayCents);
}

/** 每一档权益格下面那句说明。旧站手机手风琴、电脑等级行与 `/v2/vip` 共用这一份(门槛说法来自纯层清单,不另拼)。 */
export function tierPerkNotes(tier: TierMoney, view: { stipend: StipendSwitches }, rows: ReturnType<typeof vipBenefitRows>): Record<string, string> {
  const rowOf = (key: string) => rows.find((row) => row.key === key);
  return {
    levelUpCents: `首次达到 VIP ${tier.level} 时一次性发放`,
    weeklyCents: rowOf('weeklyGate')?.value(tier) ?? '',
    monthlyCents: rowOf('monthlyGate')?.value(tier) ?? '',
    birthdayCents: `生日当天自动发放，需提前 ${view.stipend.birthdayMinSetDays} 天设置生日`,
    dailyRebateCapCents: '每日返水上限，等级越高上限越高',
  };
}
