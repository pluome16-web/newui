import { AdminRootLayout } from '@/components/admin/AdminRootLayout';

export const metadata = { title: '平台后台' };

// 平台后台。准入判定与外壳装配在 AdminRootLayout 里两侧共用 —— 这里只声明「我是平台侧」。
export default function PlatformAdminLayout({ children }: { children: React.ReactNode }) {
  return <AdminRootLayout side="platform">{children}</AdminRootLayout>;
}
