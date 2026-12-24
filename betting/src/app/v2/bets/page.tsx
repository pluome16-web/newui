import { redirect } from 'next/navigation';
import { requirePlayerUiV2 } from '../gate';
import { signedInHere } from '../(auth)/signedIn';
import { v2LoginHref } from '@/lib/v2/nextPath';
import { BetsPage } from '@/components/v2/pages/bets/BetsPage';
import '@/components/v2/pages/bets/bets.css';

export const dynamic = 'force-dynamic';

// /v2 投注记录(T02)。第一句开关闸;未登录 → 登录页,登录后回到这里(口径同 `/v2/funds`)。数据由页面在浏览器里取。
export default async function V2BetsPageRoute() {
  await requirePlayerUiV2();
  if (!(await signedInHere())) redirect(v2LoginHref('/v2/bets'));
  return <BetsPage />;
}
