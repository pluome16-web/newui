// 由 2026-08-13「平台/租户后台地址分离」拆出(PRD `2026-08-12-admin-url-split` 批 C)。
// **拆的是「这一页给谁看、怎么组装」,不是「这个数怎么算、长什么样」** ——
// 展示组件与查询层两侧共用、只搬不抄:抄成两份必然漂,而漂掉的形态是
// 同一笔钱在两个后台长得不一样。
import { pageGuard } from '@/lib/adminSession';
import { accountScopeOf } from '@/lib/adminScope';
import { listAdminAudit, listAuditActions, listAuditTargetTypes } from '@/lib/adminAuditList';
import { toJsonSafe } from '@/lib/api';
import { AuditTable } from '@/app/admin/audit/AuditTable';

export default async function PlatformAuditPage() {
  const op = await pageGuard('audit.view', { side: 'platform' });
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
