import { AdminLoginForm } from '@/components/admin/AdminLoginForm';

/**
 * **租户后台登录**。只认 `tenantId !== null` 的操作员。
 *
 * 标题与副标题**不许提到平台后台**(PRD §3.2)—— 这个页面是租户运营看得到的,
 * 而"租户根本不知道平台后台存在"正是分两个入口的目的。
 */
export default function TenantAdminLoginPage() {
  return <AdminLoginForm side="tenant" title="运营管理后台" subtitle="仅限授权管理员登录" />;
}
