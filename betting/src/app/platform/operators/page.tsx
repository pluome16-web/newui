// 由 2026-08-13「平台/租户后台地址分离」拆出(PRD `2026-08-12-admin-url-split` 批 C)。
// **拆的是「这一页给谁看、怎么组装」,不是「这个数怎么算、长什么样」** ——
// 展示组件与查询层两侧共用、只搬不抄:抄成两份必然漂,而漂掉的形态是
// 同一笔钱在两个后台长得不一样。
import { pageGuard } from '@/lib/adminSession';
import { OperatorsClient } from '@/app/admin/operators/OperatorsClient';

export default async function PlatformOperatorsPage() {
  const op = await pageGuard('operators.manage', { side: 'platform' });
  return <OperatorsClient isPlatform section="operators" meId={op.id} meIsSuper={op.isSuper} />;
}
