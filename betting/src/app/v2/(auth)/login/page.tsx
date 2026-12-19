import { redirect } from 'next/navigation';
import { requirePlayerUiV2 } from '../../gate';
import { firstParam, signedInHere } from '../signedIn';
import { safeV2Next } from '@/lib/v2/nextPath';
import V2AuthView from '@/components/v2/pages/auth/V2AuthView';

export const dynamic = 'force-dynamic';
export const metadata = { title: '登录' };

// /v2 登录页(P1)。已登录 → 服务端直接回 `?next=`(过 safeV2Next,只认 /v2 开头);未登录 → 登录表单。
export default async function V2LoginPage({ searchParams }: { searchParams: { next?: string | string[] } }) {
  await requirePlayerUiV2();
  const next = firstParam(searchParams.next);
  if (await signedInHere()) redirect(safeV2Next(next));
  return <V2AuthView mode="login" next={next} />;
}
