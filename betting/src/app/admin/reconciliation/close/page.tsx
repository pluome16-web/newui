import { pageGuard, hasPermission } from '@/lib/adminSession';
import { loadClosePage } from '@/lib/reconBalanceSheetPage';
import { CLOSE_LINK_PERMISSIONS, closeDeepLinkQuery } from '@/lib/reconBalanceSheetViewSpec';
import { toJsonSafe } from '@/lib/api';
import { CloseClient, type ClosePageJson } from './CloseClient';

/**
 * 余额调节(T15 第③段,PRD §4.8 · T10 页;战役「对账优化」)。权限 `recon.manage`,只读。
 * 首屏服务端直出,与接口读同一个 `loadClosePage`、过同一个序列化器;地址栏 `?from=&to=&channel=&outcome=` 直达,
 * 参数不合法照常按默认范围(本租户最新一张表往前 7 天)打开、不报错。T22 以后往这一页加日终确认。
 */
export default async function ReconciliationClosePage({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const op = await pageGuard('recon.manage', { tenantOnly: true });
  const granted = new Set<string>(CLOSE_LINK_PERMISSIONS.filter((k) => hasPermission(op, k)));
  const data = await loadClosePage(op.tenantId!, closeDeepLinkQuery(searchParams ?? {}), granted);
  return <CloseClient initial={toJsonSafe(data) as unknown as ClosePageJson} />;
}
