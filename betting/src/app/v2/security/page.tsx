import { redirect } from 'next/navigation';
import { requirePlayerUiV2 } from '../gate';
import { signedInEvenIfSuspended } from '../(auth)/signedIn';
import { v2LoginHref } from '@/lib/v2/nextPath';
import { SecurityPage } from '@/components/v2/pages/security/SecurityPage';
import '@/components/v2/pages/security/security.css';

export const dynamic = 'force-dynamic';

// /v2 安全中心(T04)。第一句开关闸;未登录 → 登录页,登录后回到这里(口径同 `/v2/me`)。数据由页面在浏览器里取。
export default async function V2SecurityPageRoute() {
  await requirePlayerUiV2();
  if (!(await signedInEvenIfSuspended())) redirect(v2LoginHref('/v2/security'));
  return <SecurityPage />;
}
