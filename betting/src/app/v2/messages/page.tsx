import { redirect } from 'next/navigation';
import { requirePlayerUiV2 } from '../gate';
import { signedInHere } from '../(auth)/signedIn';
import { v2LoginHref } from '@/lib/v2/nextPath';
import { MessagesPage } from '@/components/v2/pages/messages/MessagesPage';
import '@/components/v2/pages/messages/messages.css';

export const dynamic = 'force-dynamic';

// /v2 消息与公告(T03)。第一句开关闸;未登录 → 登录页,登录后回到原来那个页签。数据由页面在浏览器里取。
export default async function V2MessagesPageRoute({ searchParams }: { searchParams: { tab?: string | string[] } }) {
  await requirePlayerUiV2();
  if (searchParams.tab === 'notices' && !(await signedInHere())) redirect(v2LoginHref('/v2/messages?tab=notices'));
  if (!(await signedInHere())) redirect(v2LoginHref('/v2/messages'));
  return <MessagesPage />;
}
