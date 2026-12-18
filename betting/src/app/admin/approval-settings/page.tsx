import { pageGuard } from '@/lib/adminSession';
import { ApprovalSettingsClient } from './ApprovalSettingsClient';

// 审批设置(2026-09-22 从「审批待办」`/admin/approvals` 拆出,PO 拍板)。**只属于租户后台** ——
// 平台不参与租户的审批(2026-08-02 用户拍板),与 `/admin/approvals` 同一条理由。
// 不挂页面级权限(与 `/admin/approvals` 同一个准入):`GET /api/admin/approvals/config` 本身
// 对任何租户操作员开放只读,`canEdit` 字段(取 `settings.manage`)由页面据此决定能不能保存 ——
// 菜单登记的 `perm: 'approvals.review'` 只控制侧栏看不看得到入口,不是页面准入闸。
export default async function ApprovalSettingsPage() {
  await pageGuard(undefined, { side: 'tenant' });
  return <ApprovalSettingsClient />;
}
