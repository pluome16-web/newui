import { pageGuard } from '@/lib/adminSession';
import { TokenCatalogClient } from './TokenCatalogClient';

export default async function PlatformTokensPage() {
  await pageGuard('tenants.manage');
  // 数据由客户端拉:这一页要「保存后立刻看到链上核验结果」,首屏直出没有意义。
  return <TokenCatalogClient />;
}
