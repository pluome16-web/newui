import { pageGuard } from '@/lib/adminSession';
import { llmPageView } from '@/lib/adminLlmView';
import { toJsonSafe } from '@/lib/api';
import { LlmClient } from './LlmClient';

export const dynamic = 'force-dynamic';

// 租户自己的大模型配置(密钥/上限)。2026-08-13 补闸:此前这一页**一道闸都没有**
// —— 没有会话检查、没有权限检查、也没有租户检查,而 `TENANT_ONLY_PATHS` 里
// 正登记着它并声称「平台超管访问会被重定向」。数据没漏(接口一律 tenantOnly),
// 但平台运营能打开一个声称属于他的配置页,填什么都存不进去。
export default async function LlmPage() {
  const op = await pageGuard('settings.manage', { side: 'tenant' });
  // 首屏服务端直出;一律过 `toJsonSafe`。
  const initialData = toJsonSafe(await llmPageView(op.tenantId ?? ''));
  return <LlmClient initialData={initialData} />;
}
