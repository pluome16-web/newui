import { pageGuard } from '@/lib/adminSession';
import { tenantFilterOf } from '@/lib/adminScope';
import { listAdminTransactions } from '@/lib/adminTransactionList';
import { TransactionsTable } from './TransactionsTable';

export default async function TransactionsPage() {
  const op = await pageGuard('transactions.view', { tenantOnly: true });
  // 首屏(不带筛选)服务端直出。读侧与接口同一份实现;作用域从已拿到的 operator 推出,
  // 不再跑一次 adminScope(那是又一轮鉴权查询)。
  // 首屏也要带**全集条数**:不带的话分页器一开始只显示一页,运营会以为就这么多。
  const { transactions, total } = await listAdminTransactions({ tenantFilter: tenantFilterOf(op) });
  return <TransactionsTable initialRows={transactions} initialTotal={total} />;
}
