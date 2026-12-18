import { getCurrentUser } from '@/lib/auth';
import { BonusPanel } from '@/components/BonusPanel';
import { LoginButton } from '@/components/AuthButtons';
import { PromoIntro } from '@/components/aurora/PromoNav';

// 奖金中心页(从钱包页拆出):进行中(FIFO 置顶)+ 排队 + 历史 + 锁定奖金概要。
// 数据来自 GET /api/account/bonus;奖金来自充值/返现/手动/VIP 四件套礼金,锁定后打够
// 流水自动转入可提现余额。
//
// 2026-09-11 起是优惠中心的「奖金」标签:大标题「优惠」由外框渲染,本页只留那一行说明。
// 钱包的入口在顶栏余额/头像下拉/底部 Tab,一处没少。
export default async function BonusPage() {
  const user = await getCurrentUser();

  if (!user) {
    return (
      <div className="space-y-5">
        <PromoIntro subtitle="充值/返现/VIP 礼金的打码进度,解锁后自动转入可提现余额。" />
        <div className="glass flex flex-wrap items-center justify-between gap-3 rounded-3xl p-5 sm:p-6">
          <p className="text-sm" style={{ color: 'var(--au-sub)' }}>登录后查看你的进行中奖金、排队礼金与打码进度。</p>
          <LoginButton label="登录解锁" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PromoIntro subtitle="充值/返现/VIP 礼金的打码进度,解锁后自动转入可提现余额。" />
      {/* 电脑端:套原型 `.card`「我的奖金」(与 VIP 页那块同一个 `BonusPanel`);手机这层 div 没有任何样式。 */}
      <div className="pc-bonus-card">
        <h2 className="pc-bonus-h hidden lg:flex">我的奖金<small>发出去的钱,在这里看打码进度</small></h2>
        <BonusPanel />
      </div>
    </div>
  );
}
