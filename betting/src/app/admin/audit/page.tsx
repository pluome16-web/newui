import { pageGuard } from '@/lib/adminSession';
import { accountScopeOf } from '@/lib/adminScope';
import { listAdminAudit, listAuditActions, listAuditTargetTypes } from '@/lib/adminAuditList';
import { toJsonSafe } from '@/lib/api';
import { AuditTable } from './AuditTable';

export default async function TenantAuditPage() {
  const op = await pageGuard('audit.view', { side: 'tenant' });
  // 首屏服务端直出;作用域是 **accountScope(按组织)**,不是 tenantFilter —— 见读侧注释。
  // 首屏服务端直出**默认窗口**(最近 7 天);更早的由客户端按游标续取。
  const scope = accountScopeOf(op);
  const [first, actions, targetTypes] = await Promise.all([
    listAdminAudit({ accountScope: scope }),
    listAuditActions({ accountScope: scope }),
    listAuditTargetTypes({ accountScope: scope }),
  ]);
  const { logs, hasMore, defaultDays } = toJsonSafe(first);
  return <AuditTable initialRows={logs} initialHasMore={hasMore} actions={actions} targetTypes={targetTypes} defaultDays={defaultDays} />;
}
