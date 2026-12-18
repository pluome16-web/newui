import { pageGuard, hasPermission } from '@/lib/adminSession';
import { tenantFilterOf } from '@/lib/adminScope';
import { listAdminDeposits } from '@/lib/adminDepositList';
import { tenantById } from '@/lib/tenant';
import { toJsonSafe } from '@/lib/api';
import { DepositsClient } from './DepositsClient';

export default async function DepositsPage() {
  const op = await pageGuard('deposits.view', { tenantOnly: true });
  // 首屏服务端直出。**一律过 `toJsonSafe`**:它和接口的 `jsonOk` 是同一个序列化器,
  // 由构造保证「直传」与「翻页后拉到的」完全同形(BigInt→字符串、Date→ISO 串)。
  // 租户行要一起取:「牌价旧了没有」那条提醒由读侧算(FP-07),不传就静默没有。
  const tenant = op.tenantId ? await tenantById(op.tenantId) : null;
  const initial = toJsonSafe(await listAdminDeposits({ tenantFilter: tenantFilterOf(op), tenant }));
  return <DepositsClient canReview={hasPermission(op, 'deposits.review')} initial={initial} />;
}
