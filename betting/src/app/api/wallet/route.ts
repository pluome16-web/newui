import { requireUserEvenIfSiteSuspended } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { getUserBalance } from '@/lib/ledger';
import { fromMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { jsonOk, handleError } from '@/lib/api';
import { FROZEN_WITHDRAWAL_STATUSES } from '@/lib/withdrawNotice';
import { readLowBalanceAt } from '@/lib/lowBalanceSignal';

// Single USD balance — the standard currency for play / winnings / withdrawals.
export async function GET() {
  try {
    const user = await requireUserEvenIfSiteSuspended();
    const balance = await getUserBalance(user.id, user.tenantId, ACCOUNT_CURRENCY);
    // Withdrawals in flight: the funds are already held (debited); surface the
    // amount so the player sees it's frozen-pending, not lost.
    //
    // 状态集走**共享口径**(2026-08-31 盘点 #5)。这里原来只算 `PENDING`,而钱包页
    // 服务端首屏算的是 `PENDING + PROCESSING` —— 同一张卡两个数据源、两份 where。
    // 加密提现被自动放行后是 `PROCESSING`,于是玩家进页面看到「已冻结 $100」,
    // 切个窗口回来(卡片挂着 focus 刷新)那一行**整个消失**,而余额还是少的。
    const pendingAgg = await prisma.transaction.aggregate({
      _sum: { amount: true },
      where: { tenantId: user.tenantId, userId: user.id, type: 'WITHDRAWAL', status: { in: [...FROZEN_WITHDRAWAL_STATUSES] } },
    });
    const pendingWithdrawal = pendingAgg._sum.amount ?? 0n;
    return jsonOk({
      currency: ACCOUNT_CURRENCY,
      balance: balance.toString(),
      display: fromMinorUnits(balance, ACCOUNT_CURRENCY),
      pendingWithdrawal: fromMinorUnits(pendingWithdrawal, ACCOUNT_CURRENCY),
      // 三方游戏里刚被钱包拒过「余额不足」(≤60s)的时刻,ISO 串或 null(task-02)。
      // **只按会话里的租户与玩家读** —— 不从 query 取任何标识;换个人的会话看不到别人的。
      lowBalanceAt: await readLowBalanceAt({ tenantId: user.tenantId, userId: user.id }),
      // Back-compat array some clients still read.
      balances: [{ currency: ACCOUNT_CURRENCY, balance: balance.toString(), display: fromMinorUnits(balance, ACCOUNT_CURRENCY) }],
    });
  } catch (e) {
    return handleError(e);
  }
}
