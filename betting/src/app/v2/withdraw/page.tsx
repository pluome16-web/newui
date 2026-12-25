import { redirect } from 'next/navigation';
import { withdrawCooldownText } from '@/app/(member)/wallet/withdrawCooldown';
import { getUserEvenIfSiteSuspended } from '@/lib/auth';
import { v2LoginHref } from '@/lib/v2/nextPath';
import { WithdrawPage } from '@/components/v2/pages/withdraw/WithdrawPage';
import { requirePlayerUiV2 } from '../gate';
import { signedInEvenIfSuspended } from '../(auth)/signedIn';
import '@/components/v2/pages/security/security.css';
import '@/components/v2/pages/withdraw/withdraw.css';

export const dynamic = 'force-dynamic';

// /v2 提款(T08)。第一句开关闸;未登录 → 登录页,登录后回到这里(口径同 `/v2/me`)。
// 「密码重置冷静期」那句由服务端给(与旧站同一份取法),余额、规则、地址由页面在浏览器里取。
export default async function V2WithdrawPageRoute() {
  await requirePlayerUiV2();
  if (!(await signedInEvenIfSuspended())) redirect(v2LoginHref('/v2/withdraw'));
  const user = await getUserEvenIfSiteSuspended();
  if (!user) redirect(v2LoginHref('/v2/withdraw'));
  return <WithdrawPage resetNotice={await withdrawCooldownText(user)} />;
}
