import { PageSkeleton } from '@/components/admin/PageSkeleton';

// 平台后台的路由级骨架。**骨架组件只有一份**,两侧共用(抄两份必然漂,
// 而漂掉的形态是两个后台的等待态长得不一样)。
export default function PlatformLoading() {
  return <PageSkeleton />;
}
