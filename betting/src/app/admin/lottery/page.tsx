import { redirect } from 'next/navigation';
import { pageGuard, hasPermission } from '@/lib/adminSession';
import { lotteryHistoryAccess } from '@/lib/lotteryHistorySpec';
import { isInstanceMode } from '@/lib/deploymentMode';
import { LotteryClient } from './LotteryClient';

// 开奖管理(录入 / 审核):三种六合彩运营角色(建期/录入/审核)任一即可进入 —— 所以不传单一权限键,
// 由下面三选一自己判;具体动作在客户端按权限显隐、API 再复检。平台运营不参与租户开奖。
// (2026-09-11 战役「六合彩修复」T14 拆页,D-164)建期那一半去了「期次管理」`/admin/lottery-draws`,本页准入不变。
// ⚠️ 改准入要同步菜单(`permissions.ts` 那一项的 `anyPerms`):`test/lotteryAdminSplit.test.ts` 钉着两边相等。
export default async function LotteryPage() {
  const op = await pageGuard(undefined, { side: 'tenant' });
  const canManage = hasPermission(op, 'lottery.manage');
  const canEnter = hasPermission(op, 'lottery.enter');
  const canReview = hasPermission(op, 'lottery.review');
  if (!canManage && !canEnter && !canReview) redirect('/admin');
  // 「历史开奖」页签(T15):能进本页的人都看得到列表;导入 / 改 / 删只给录号或建期权限(Q-F2 = A),
  // 口径与接口复检同一份 `lotteryHistoryAccess`。
  const { canWrite: canWriteHistory } = lotteryHistoryAccess((k) => hasPermission(op, k));
  // 部署形态只有服务端知道(`DEPLOYMENT_MODE`),在这里判好传下去 ——「结算中」那格的提示按它说(T10)。
  return <LotteryClient canEnter={canEnter} canReview={canReview} canWriteHistory={canWriteHistory} selfHosted={isInstanceMode()} />;
}
