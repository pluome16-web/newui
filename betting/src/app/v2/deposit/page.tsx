import { redirect } from 'next/navigation';
import { requirePlayerUiV2 } from '../gate';
import { signedInHere } from '../(auth)/signedIn';
import { v2LoginHref } from '@/lib/v2/nextPath';
import { DepositPage } from '@/components/v2/pages/deposit/DepositPage';
import '@/components/v2/pages/security/security.css';
import '@/components/v2/pages/deposit/deposit.css';

export const dynamic = 'force-dynamic';

// /v2 充值(T07)。第一句开关闸;未登录 → 登录页,登录后回到这里(口径同 `/v2/me`)。数据由页面在浏览器里取。
// 支付平台付完款跳回的也是这里(`lib/deposits.ts` 的 `depositReturnPath`),地址不带单号,页面自己找在途单。
export default async function V2DepositPageRoute() {
  await requirePlayerUiV2();
  if (!(await signedInHere())) redirect(v2LoginHref('/v2/deposit'));
  return <DepositPage />;
}
