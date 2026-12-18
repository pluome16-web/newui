import { pageGuard, hasPermission } from '@/lib/adminSession';
import { tenantFilterOf } from '@/lib/adminScope';
import { listRiskFlags } from '@/lib/adminRiskList';
import { RiskClient } from './RiskClient';

export default async function TenantRiskPage() {
  const op = await pageGuard('risk.view', { side: 'tenant' });
  // 首屏(默认 OPEN)服务端直出 —— 省掉「挂载 → useEffect → 打接口」那一整个往返。
  // 读侧与接口**同一份实现**(`lib/adminRiskList`);作用域由 `tenantFilterOf` 从
  // 已经拿到的 operator 推出来,不再跑一次 adminScope(那是又一轮鉴权查询)。
  // 不传页码 = 第 1 页、每页 20 条(2026-09-18 T03 起服务端分页),总数随 `total` 一起下发。
  const initialData = await listRiskFlags({ tenantFilter: tenantFilterOf(op) });
  return (
    <RiskClient
      initialData={initialData}
      canManageUsers={hasPermission(op, 'users.manage')}
      canNotify={hasPermission(op, 'notifications.manage')}
      canReview={hasPermission(op, 'withdrawals.review')}
      canResolve={hasPermission(op, 'risk.resolve')}
      canScan={hasPermission(op, 'risk.resolve')}
    />
  );
}
