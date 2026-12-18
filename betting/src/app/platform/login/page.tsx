import { AdminLoginForm } from '@/components/admin/AdminLoginForm';

/** **平台后台登录**。只认 `tenantId === null` 的操作员(平台运营)。 */
export default function PlatformAdminLoginPage() {
  return <AdminLoginForm side="platform" title="平台后台" subtitle="仅限平台运营登录" />;
}
