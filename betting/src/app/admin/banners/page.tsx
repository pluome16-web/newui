import { pageGuard } from '@/lib/adminSession';
import { BannersClient } from './BannersClient';

// Banner 是各租户自己的营销位,平台不代管。
export default async function AdminBannersPage() {
  await pageGuard('marketing.manage', { side: 'tenant' });
  return <BannersClient />;
}
