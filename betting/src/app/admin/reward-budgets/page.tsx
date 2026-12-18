import { pageGuard } from '@/lib/adminSession';
import { PageTitle } from '../PageTitle';
import { RewardBudgetForm } from '../config/RewardBudgetForm';

// (2026-07-25)原为「系统配置」页的一个 Tab。拆成独立页的理由:它们各自是一块完整的
// 业务配置,而 8 个 Tab 的聚合页让运营必须先记住"它在第几个 Tab"才能找到。
export default async function Page() {
  await pageGuard('settings.manage', { tenantOnly: true });
  return (
    <div>
      <PageTitle title="营销预算" desc="签到 / 推广返佣 / 里程碑 / VIP 四个机制的累计发放额度上限。" />
      <RewardBudgetForm />
    </div>
  );
}
