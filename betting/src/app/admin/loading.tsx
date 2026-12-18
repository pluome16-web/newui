import { PageSkeleton } from '@/components/admin/PageSkeleton';

// 租户后台的路由级骨架。它渲染在 `AdminRootLayout` **里面**,所以侧边栏与页头保持不动,
// 只有内容区变成骨架 —— 这正是运营需要看到的:「我点的那一下收到了,正在换内容」。
export default function AdminLoading() {
  return <PageSkeleton />;
}
