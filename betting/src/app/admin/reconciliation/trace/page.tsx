import { pageGuard, hasPermission } from '@/lib/adminSession';
import { traceFunds } from '@/lib/fundsTrace';
import { traceDeepLinkQuery, TRACE_LINK_PERMISSIONS } from '@/lib/fundsTraceSpec';
import { toJsonSafe } from '@/lib/api';
import { availableNetworks } from '@/lib/networks';
import { TraceClient, type TraceData } from './TraceClient';

/**
 * 资金追踪(T19a,PRD §5.1 T9)。权限 `deposits.view`(PO 定,D-598),只读。
 * 地址栏 `?type=&q=` 直达(D-599,调节表逐项链到这里):**参数合法就在服务端直接查好首屏**,
 * 不合法照常显示空搜索框、不报错。首屏与接口读同一个 `traceFunds`,过同一个序列化器。
 */
export default async function ReconciliationTracePage({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const op = await pageGuard('deposits.view', { tenantOnly: true });
  const initialQuery = traceDeepLinkQuery(searchParams ?? {});
  let initial: TraceData | null = null;
  if (initialQuery) {
    const granted = new Set<string>(TRACE_LINK_PERMISSIONS.filter((k) => hasPermission(op, k)));
    const r = await traceFunds({ tenantId: op.tenantId!, type: initialQuery.type, q: initialQuery.q, granted });
    if (r.ok) initial = toJsonSafe({ query: r.query, nodes: r.nodes, players: r.players, notices: r.notices, emptyText: r.emptyText }) as TraceData;
  }
  // T19b:「代玩家建单」按钮只给有 `deposits.reportMissing` 的人(PO 定 B,D-606);链选项 = 本环境开放的链。
  const canReport = hasPermission(op, 'deposits.reportMissing');
  const networks = canReport ? availableNetworks().map((n) => ({ value: n.network, label: n.label })) : [];
  return <TraceClient initialQuery={initialQuery} initial={initial} canReport={canReport} networks={networks} />;
}
