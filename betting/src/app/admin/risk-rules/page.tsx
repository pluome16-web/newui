import { pageGuard } from '@/lib/adminSession';
import { adminTenantConfigView } from '@/lib/adminTenantConfig';
import { toJsonSafe } from '@/lib/api';
import { PageTitle } from '../PageTitle';
import { RiskRulesForm } from '../risk/RiskRulesForm';

// (2026-07-25)原为「系统配置」页的一个 Tab。拆成独立页的理由:它们各自是一块完整的
// 业务配置,而 8 个 Tab 的聚合页让运营必须先记住"它在第几个 Tab"才能找到。
export default async function Page() {
  const op = await pageGuard('settings.manage', { tenantOnly: true });
  // 首屏配置服务端直出。读侧与接口**同一份实现**(`lib/adminTenantConfig`),
  // 一律过 `toJsonSafe`(与接口 `jsonOk` 同一个序列化器)。
  const { config } = toJsonSafe(await adminTenantConfigView(op.tenantId ?? ''));
  return (
    <div>
      <PageTitle title="风控规则" desc="投注/充值/提现的风险阈值与处置动作;高风险玩家强制进人工审核。" />
      <RiskRulesForm initialConfig={config as Record<string, unknown>} />
    </div>
  );
}
