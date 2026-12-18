import { getCurrentUser } from '@/lib/auth';
import { RebateCenter } from './RebateCenter';
import { LoginButton } from '@/components/AuthButtons';
import { PromoIntro } from '@/components/aurora/PromoNav';

// 返水中心页(从 VIP 中心拆出返水相关):返水比例表 + 返水明细 + 返水规则。数据同源
// GET /api/vip(比例)+ /api/vip/rewards(明细);VIP 关闭时接口返回 enabled:false,
// 客户端隐藏内容。VIP 中心保留等级/福利/礼金,两页互相跳转。
export default async function RebatePage() {
  const user = await getCurrentUser();

  if (!user) {
    return (
      <div className="space-y-5">
        <PromoIntro subtitle="有效投注自动计提返水,满门槛一键领取到可用余额。" />
        <div className="glass flex flex-wrap items-center justify-between gap-3 rounded-3xl p-5 sm:p-6">
          <p className="text-sm" style={{ color: 'var(--au-sub)' }}>登录后查看各游戏/分类的返水比例与你的返水明细。</p>
          <LoginButton label="登录解锁" />
        </div>
      </div>
    );
  }

  return <RebateCenter />;
}
