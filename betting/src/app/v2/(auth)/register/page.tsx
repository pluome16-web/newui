import { redirect } from 'next/navigation';
import { requirePlayerUiV2 } from '../../gate';
import { firstParam, signedInHere } from '../signedIn';
import { safeV2Next } from '@/lib/v2/nextPath';
import { normalizeReferralCodeInput } from '@/lib/referralCodeSpec';
import V2AuthView from '@/components/v2/pages/auth/V2AuthView';

export const dynamic = 'force-dynamic';
export const metadata = { title: '注册' };

// /v2 注册页(P1)。邀请码与旧注册页同一口径:服务端读 `?ref=`(推广链接带来的码),规范化后预填;已登录 → 回 `?next=`。
export default async function V2RegisterPage({ searchParams }: { searchParams: { next?: string | string[]; ref?: string | string[] } }) {
  await requirePlayerUiV2();
  const next = firstParam(searchParams.next);
  if (await signedInHere()) redirect(safeV2Next(next));
  const ref = normalizeReferralCodeInput(firstParam(searchParams.ref)).slice(0, 64) || undefined;
  return <V2AuthView mode="register" next={next} linkRef={ref} />;
}
