import { pageGuard } from '@/lib/adminSession';
import { listBlockedAddresses } from '@/lib/blockedWithdrawalAddresses';
import { PageTitle } from '../PageTitle';
import { BlockedAddressesSection } from '../withdrawals/BlockedAddressesSection';

// 从「提现规则」页拆出来的独立页(2026-09-22 PO 拍板)。组件本身早就是自成一体的一节
// (`BlockedAddressesSection`:自己的读写接口、自己的增删,不受「保存提现规则」管辖),
// 拆页只是换了个挂载的地方,组件与接口 `api/admin/withdrawal-rules/blocked-addresses`
// 一个字都没动——组件只搬不抄(拆页纪律 ②),不复制第二份。
export default async function Page() {
  const op = await pageGuard('settings.manage', { tenantOnly: true });
  const blocked = (await listBlockedAddresses(op.tenantId ?? '')).map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
  return (
    <div>
      <PageTitle title="提现地址黑名单" desc="拉黑发现被盗币 / 洗钱的收款地址,本租户任何玩家都提不到、也绑不进地址簿。" />
      <BlockedAddressesSection initialItems={blocked} />
    </div>
  );
}
