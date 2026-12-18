import { pageGuard, operatorPermissions } from '@/lib/adminSession';
import { prisma } from '@/lib/prisma';
import { platformDefaultMinDepositUsd } from '@/lib/custody';
import { tenantProviderLimitsView } from '@/lib/providerLimits';
import { buildRiskPolicy } from '@/lib/riskPolicySpec';
import { PageTitle } from '../PageTitle';
import { RiskPolicyView } from './RiskPolicyView';

// 风控策略(2026-09-21,战役「风控与审计整改」T41):**只读总览** —— 按业务流程列出每道关卡此刻开着还是关着。
// 它不能改任何东西:要改,点那一行的「去配置」到原来的配置页(不搬编辑入口、不给旧页加跳转)。
//
// ── 数据只读会话所属租户的配置 ────────────────────────────────────────────────
// `tenantId` 只取自会话(`op.tenantId`),不信任何传参;平台侧进不来(`tenantOnly` → 平台操作员被弹回平台首页)。
// 读的是**完整**的租户配置(含托管子树,因为国库地址与出款密钥也是关卡),但判定层的产出里只有「几个地址 / 已设置」
// 这类说法,配置原值(含密文)一个字都不进页面数据。
//
// ── 条目清单不是手抄的 ──────────────────────────────────────────────────────
// 由 T13a 的登记表推出(见 `lib/riskPolicySpec.ts` 文件头)。新加一道闸,总览自动多一行;
// 「新增一道闸要同步总览」的唯一人工步骤是给它指定「归哪个流程、去哪个页面」,漏了会有守卫点名。
export default async function Page() {
  const op = await pageGuard('settings.manage', { tenantOnly: true });
  const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: op.tenantId! } });
  const config = (tenant.config ?? {}) as Record<string, unknown>;
  const providerLimits = await tenantProviderLimitsView(config);
  const view = buildRiskPolicy({
    config,
    ctx: { platformMinDepositUsd: platformDefaultMinDepositUsd() },
    providerLimits,
    permissions: operatorPermissions(op),
  });
  return (
    <div>
      <PageTitle
        title="风控策略"
        desc="这里只看各道风控关卡现在开没开;要改,点对应那一行的「去配置」到该配置页。"
      />
      <RiskPolicyView view={view} />
    </div>
  );
}
