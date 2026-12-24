import { requirePlayerUiV2 } from '../gate';
import { resolveTenant } from '@/lib/tenant';
import { parseWithdrawalConfig } from '@/lib/withdrawalConfigSpec';
import { ResetPage } from '@/components/v2/pages/password/ResetPage';
import '@/components/v2/pages/password/password.css';

export const dynamic = 'force-dynamic';

// /v2 设置新密码(T03,未登录可达)。只从 `?token=` 进来;冷静期时长按本租户「提现规则」取,同旧站 `/reset-password`。
export default async function V2ResetPasswordRoute({ searchParams }: { searchParams: { token?: string | string[] } }) {
  await requirePlayerUiV2();
  const token = typeof searchParams.token === 'string' ? searchParams.token.trim() : '';
  const cooldownHours = parseWithdrawalConfig((await resolveTenant())?.config).resetCooldownHours;
  return <ResetPage initialToken={token} cooldownHours={cooldownHours} />;
}
