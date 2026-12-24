import { redirect } from 'next/navigation';
import { requirePlayerUiV2 } from '../gate';
import { signedInHere } from '../(auth)/signedIn';
import { v2LoginHref } from '@/lib/v2/nextPath';
import { VipPage } from '@/components/v2/pages/vip/VipPage';
import '@/components/v2/pages/vip/claim.css';
import '@/components/v2/pages/vip/vip.css';

export const dynamic = 'force-dynamic';

// /v2 VIP 特权(T05)。第一句开关闸;未登录 → 登录页,登录后回到这里。数据由页面在浏览器里取。
export default async function V2VipPageRoute() {
  await requirePlayerUiV2();
  if (!(await signedInHere())) redirect(v2LoginHref('/v2/vip'));
  return <VipPage />;
}
