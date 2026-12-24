import { redirect } from 'next/navigation';
import { requirePlayerUiV2 } from '../gate';
import { signedInHere } from '../(auth)/signedIn';
import { v2LoginHref } from '@/lib/v2/nextPath';
import { FundsPage } from '@/components/v2/pages/funds/FundsPage';
import '@/components/v2/pages/funds/funds.css';

export const dynamic = 'force-dynamic';

// /v2 资金明细(T01)。第一句开关闸;未登录 → 登录页,登录后回到这里(口径同 `/v2/me`)。数据由页面在浏览器里取。
export default async function V2FundsPageRoute() {
  await requirePlayerUiV2();
  if (!(await signedInHere())) redirect(v2LoginHref('/v2/funds'));
  return <FundsPage />;
}
