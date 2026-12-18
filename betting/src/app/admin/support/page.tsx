import { pageGuard } from '@/lib/adminSession';
import { SupportClient } from './SupportClient';

export const dynamic = 'force-dynamic';

// 租户自己的 AI 客服接入配置。2026-08-13 补闸,原因同 `/admin/llm`:此前无任何闸。
export default async function SupportPage() {
  await pageGuard('settings.manage', { side: 'tenant' });
  return <SupportClient />;
}
