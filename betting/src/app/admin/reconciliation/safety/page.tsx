import { pageGuard, hasPermission } from '@/lib/adminSession';
import { loadSafetyPage } from '@/lib/reconSafetyPage';
import { CLOSE_LINK_PERMISSIONS } from '@/lib/reconBalanceSheetViewSpec';
import { toJsonSafe } from '@/lib/api';
import type { SafetyPageData } from '@/lib/reconSafetyViewSpec';
import { SafetyClient } from './SafetyClient';

/**
 * 资金安全(T28,战役「对账优化」,PRD §5.1 T6 页):付不付得出钱 · 账本自洽吗 · 账实相符吗。权限 `recon.manage`,只读。
 * 首屏服务端直出,与接口读同一个 `loadSafetyPage`、过同一个序列化器;「刷新」按钮再调接口。
 */
export default async function ReconciliationSafetyPage() {
  const op = await pageGuard('recon.manage', { tenantOnly: true });
  const granted = new Set<string>(CLOSE_LINK_PERMISSIONS.filter((k) => hasPermission(op, k)));
  const data = await loadSafetyPage(op.tenantId!, granted);
  return <SafetyClient initial={toJsonSafe(data) as unknown as SafetyPageData} />;
}
