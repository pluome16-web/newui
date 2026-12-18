import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { tenantById } from '@/lib/tenant';
import { referralProgramState, referralRateConfig, type ReferralProgramState } from '@/lib/referralConfig';
import { anyRate } from '@/lib/referralDailySpec';
import { ReferralClient } from './ReferralClient';
import { MemberHeader } from '@/components/aurora/MemberHeader';

/**
 * 页头副标题跟着推广计划的**真实状态**走(2026-09-11,返佣盘点 #2)。
 * 此前无条件写「享受好友投注带来的持续返佣」—— 没配返佣、或运营关了开关的站点也这么写,
 * 玩家照着去拉人,一分都不会有。只配了里程碑、没配比例的站点同样没有「持续返佣」。
 */
function subtitleOf(state: ReferralProgramState, hasLevels: boolean): string {
  if (state === 'unconfigured') return '本站暂未开放推广返佣';
  if (state === 'off') return '推广返佣已暂停,已有佣金照常领取';
  return hasLevels ? '邀请好友注册,享受好友投注带来的持续返佣' : '邀请好友注册,达成里程碑领取奖励';
}

export default async function ReferralPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  const tenant = await tenantById(user.tenantId);

  return (
    // `pc-ac-mem`:电脑端页内间距 / 页头按原型(src/styles/pc/account.css),手机不读这个类。
    <div className="space-y-3 pc-ac-mem">
      <div className="px-1">
        <MemberHeader title="推广返佣" subtitle={subtitleOf(referralProgramState(tenant), anyRate(referralRateConfig(tenant)))} />
      </div>

      <ReferralClient />
    </div>
  );
}
