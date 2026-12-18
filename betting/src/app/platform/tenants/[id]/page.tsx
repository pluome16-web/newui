import { headers } from 'next/headers';
import { siteOriginOf } from '@/lib/adminSiteUrl';
import { pageGuard } from '@/lib/adminSession';
import { TenantDetailClient } from './TenantDetailClient';

export default async function Page({ params, searchParams }: {
  params: { id: string };
  searchParams: Record<string, string | string[] | undefined>;
}) {
  await pageGuard('tenants.manage');
  // 玩家站地址的协议与端口从**本次请求**算一次,当 props 传给客户端 ——
  // 客户端不许自己读 `window.location`(服务端拿不到,两边算出的字符串不同 = 水合失败)。
  const h = headers();
  const siteOrigin = siteOriginOf(h.get('host'), h.get('x-forwarded-proto'));
  // 初始 Tab 由**服务端**从地址栏解析,再当 props 传下去 —— 客户端不许读
  // `window.location`(服务端拿不到,两边首渲染取到不同值 = 水合失败)。
  // 合法值就是页面上那四个 key;非法值一律回落「概览」,不报错(它来自地址栏)。
  const raw = Array.isArray(searchParams.tab) ? searchParams.tab[0] : searchParams.tab;
  // 白名单就是页面上现存的三个 key。旧链接 `?tab=basic`(2026-08-28 之前分享出去的)
  // 不在其中,按下面的回落规则落到「概览与配置」—— 那正是基础配置现在所在的 Tab,
  // 所以旧链接仍然打得开对的地方,不需要单独映射。
  const initialTab = ['overview', 'games', 'billing'].includes(raw ?? '') ? raw! : 'overview';
  return <TenantDetailClient tenantId={params.id} siteOrigin={siteOrigin} initialTab={initialTab} />;
}
