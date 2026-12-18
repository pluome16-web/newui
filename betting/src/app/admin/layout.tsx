import { AdminRootLayout } from '@/components/admin/AdminRootLayout';

export const metadata = { title: '管理后台' };

// 租户后台。准入判定与外壳装配在 AdminRootLayout 里两侧共用 —— 这里只声明「我是租户侧」。
export default function TenantAdminLayout({ children }: { children: React.ReactNode }) {
  return <AdminRootLayout side="tenant">{children}</AdminRootLayout>;
}
