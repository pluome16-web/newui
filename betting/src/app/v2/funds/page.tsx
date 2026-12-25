import { redirect } from 'next/navigation';
import { requirePlayerUiV2 } from '../gate';
import { signedInEvenIfSuspended } from '../(auth)/signedIn';
import { v2LoginHref } from '@/lib/v2/nextPath';
import { FundsPage } from '@/components/v2/pages/funds/FundsPage';
import '@/components/v2/pages/funds/funds.css';

export const dynamic = 'force-dynamic';

// /v2 资金明细(T01)。第一句开关闸;未登录 → 登录页,登录后回到这里(口径同 `/v2/me`)。数据由页面在浏览器里取。
// `?type=deposit` / `?type=withdraw` = 直接看充值 / 提现分类(充值页的「充值记录」、提款页的「提款记录」);别的值一律当全部。
export default async function V2FundsPageRoute({ searchParams }: { searchParams: { type?: string | string[] } }) {
  await requirePlayerUiV2();
  const deposits = searchParams.type === 'deposit';
  const withdrawals = searchParams.type === 'withdraw';
  if (deposits && !(await signedInEvenIfSuspended())) redirect(v2LoginHref('/v2/funds?type=deposit'));
  if (withdrawals && !(await signedInEvenIfSuspended())) redirect(v2LoginHref('/v2/funds?type=withdraw'));
  if (!(await signedInEvenIfSuspended())) redirect(v2LoginHref('/v2/funds'));
  return <FundsPage initialType={deposits ? 'deposit' : withdrawals ? 'withdraw' : ''} />;
}
