import { pageGuard } from '@/lib/adminSession';
import { PromoRulesClient } from './PromoRulesClient';

// 营销活动是租户自己的日常运营,平台管的是租户本身。
export default async function AdminPromoRulesPage() {
  await pageGuard('marketing.manage', { side: 'tenant' });
  return <PromoRulesClient />;
}
