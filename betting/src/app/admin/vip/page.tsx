import { pageGuard } from '@/lib/adminSession';
import { PageTitle } from '../PageTitle';
import { VipForm } from './VipForm';

// (2026-07-25)原为「系统配置」页的一个 Tab。拆成独立页的理由:它们各自是一块完整的
// 业务配置,而 8 个 Tab 的聚合页让运营必须先记住"它在第几个 Tab"才能找到。
export default async function Page() {
  await pageGuard('settings.manage', { tenantOnly: true });
  return (
    <div>
      <PageTitle title="VIP 会员" desc="等级门槛、四件套礼金(升级/周礼金/月礼金/生日)、周/月礼金开关与双门槛(经验或充值)、返水领取门槛。" />
      <VipForm />
    </div>
  );
}
