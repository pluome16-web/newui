import { pageGuard } from '@/lib/adminSession';
import { tenantFilterOf } from '@/lib/adminScope';
import { listAdminWithdrawals } from '@/lib/adminWithdrawalList';
import { toJsonSafe } from '@/lib/api';
import { WithdrawalsManager } from './WithdrawalsManager';

export default async function WithdrawalsPage({ searchParams }: {
  searchParams?: { id?: string | string[] };
}) {
  const op = await pageGuard('withdrawals.view', { tenantOnly: true });
  // **`?id=` 要在这里就生效**(2026-09-11 实机撞到):风控页的「去处理提现」带着单号跳过来,
  // 而这一页原本一个字都不读 URL —— 运营落在整屏待审里,还得自己找是哪一笔。
  // 链接在、看起来对、什么也不做,是本项目点过名的「假配置面」形态。
  // 首屏就按它筛好,并把值交给客户端(否则运营刷新一次或点一下筛选就丢了)。
  const raw = searchParams?.id;
  const id = (Array.isArray(raw) ? raw[0] : raw ?? '').trim();
  const { withdrawals, total } = toJsonSafe(await listAdminWithdrawals({
    tenantFilter: tenantFilterOf(op),
    ...(id ? { id } : {}),
  }));
  return <WithdrawalsManager initialRows={withdrawals} initialTotal={total} initialId={id} />;
}
