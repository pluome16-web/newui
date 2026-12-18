import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { LotteryPlay } from './LotteryPlay';

// 玩家端六合彩。一期只有 hk6;lotteryCode 参数为多彩种预留。需登录。
export default async function LotteryPage({ params }: { params: { code: string } }) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  return <LotteryPlay code={params.code} />;
}
