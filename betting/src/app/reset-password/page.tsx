import { ResetClient } from './ResetClient';
import { resolveTenant } from '@/lib/tenant';
import { parseWithdrawalConfig } from '@/lib/withdrawalConfigSpec';

// 设置新密码(未登录可达)。进入方式:邮件链接或两步验证 / 支付密码验过之后带 `?token=` 跳来(客服手输码随协助重置于 2026-09-22 下线,勘误)。
export const dynamic = 'force-dynamic';

export default async function ResetPasswordPage({ searchParams }: { searchParams: { token?: string } }) {
  // 冷静期时长:重置前那句提醒要按租户「提现规则」的设置说(2026-10-07:原写死 24 小时)。
  // 解析不到租户时按默认值走(`parseWithdrawalConfig(undefined)`),与提现闸的默认一致。
  const tenant = await resolveTenant();
  const cooldownHours = parseWithdrawalConfig(tenant?.config).resetCooldownHours;
  return <ResetClient initialToken={(searchParams.token ?? '').trim()} cooldownHours={cooldownHours} />;
}
