import { redirect } from 'next/navigation';
import { addressBookProps } from '@/app/(member)/wallet/addresses/addressBookProps';
import { getUserEvenIfSiteSuspended } from '@/lib/auth';
import { v2LoginHref } from '@/lib/v2/nextPath';
import { AddressesPage } from '@/components/v2/pages/addresses/AddressesPage';
import { requirePlayerUiV2 } from '../gate';
import { signedInEvenIfSuspended } from '../(auth)/signedIn';
import '@/components/v2/pages/security/security.css';
import '@/components/v2/pages/addresses/addresses.css';

export const dynamic = 'force-dynamic';

// /v2 钱包管理(= 收款地址,T06)。第一句开关闸;未登录 → 登录页,登录后回到这里(口径同 `/v2/me`)。
// 本站规则由服务端给(与旧站同一份取法),地址列表由页面在浏览器里取。
export default async function V2AddressesPageRoute() {
  await requirePlayerUiV2();
  if (!(await signedInEvenIfSuspended())) redirect(v2LoginHref('/v2/addresses'));
  const user = await getUserEvenIfSiteSuspended();
  if (!user) redirect(v2LoginHref('/v2/addresses'));
  return <AddressesPage {...await addressBookProps(user)} />;
}
