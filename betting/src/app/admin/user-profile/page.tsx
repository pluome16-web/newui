import { pageGuard } from '@/lib/adminSession';
import { PageTitle } from '../PageTitle';
import { UserProfileConfig } from './UserProfileConfig';

export default async function Page() {
  await pageGuard('settings.manage', { tenantOnly: true });
  return (
    <div>
      <PageTitle title="画像维度配置" desc="五轴评分的因子、权重与档位线;生命周期阈值。分布横幅仅作调参对照,完整人数统计看报表。" />
      <UserProfileConfig />
    </div>
  );
}
