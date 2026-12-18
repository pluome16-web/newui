import { getCurrentUser } from '@/lib/auth';
import { VipCenter } from './VipCenter';
import { LoginButton } from '@/components/AuthButtons';
import { PromoIntro } from '@/components/aurora/PromoNav';

// VIP 中心页(亚洲模型 P4 重做):等级卡 / 福利总览 / 返水比例 / 收益流水。数据全部来自
// 新 config.vip 模型(GET /api/vip + /api/vip/rewards);VIP 关闭时接口返回 enabled:false,
// 客户端隐藏内容。旧 wageredPoints 定级 + rakeback 展示已退役。
export default async function VipPage() {
  const user = await getCurrentUser();

  if (!user) {
    return (
      <div className="space-y-5">
        <PromoIntro subtitle="有效投注得经验、逐级升级,返水与礼金自动到账。" />
        <div className="glass flex flex-wrap items-center justify-between gap-3 rounded-3xl p-5 sm:p-6">
          <p className="text-sm" style={{ color: 'var(--au-sub)' }}>登录后查看你的等级、经验进度、返水比例与礼金记录。</p>
          <LoginButton label="登录解锁" />
        </div>
      </div>
    );
  }

  return <VipCenter />;
}
