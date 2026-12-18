import { pageGuard } from '@/lib/adminSession';
import { adminTenantConfigView } from '@/lib/adminTenantConfig';
import { toJsonSafe } from '@/lib/api';
import { PageTitle } from '../PageTitle';
import { WithdrawalRulesForm } from '../withdrawals/WithdrawalRulesForm';

// (2026-07-25)原为「系统配置」页的一个 Tab。拆成独立页的理由:它们各自是一块完整的
// 业务配置,而 8 个 Tab 的聚合页让运营必须先记住"它在第几个 Tab"才能找到。
//
// ⚠️ **收款地址黑名单已拆到独立页 `/admin/withdrawal-blacklist`(2026-09-22 PO 拍板)**——
// 那一节本就是自成一体的组件(自己的接口、不受本页「保存」管辖),别把它加回来这里。
export default async function Page() {
  const op = await pageGuard('settings.manage', { tenantOnly: true });
  // 首屏配置服务端直出。读侧与接口**同一份实现**(`lib/adminTenantConfig`),
  // 一律过 `toJsonSafe`(与接口 `jsonOk` 同一个序列化器)。
  const { config } = toJsonSafe(await adminTenantConfigView(op.tenantId ?? ''));
  return (
    <div>
      <PageTitle title="提现规则" desc="单笔限额、日累计限额、手续费、是否要求支付密码,以及新收款地址冷静期。" />
      <WithdrawalRulesForm initialConfig={config as Record<string, unknown>} />
    </div>
  );
}
