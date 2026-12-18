import { pageGuard, hasPermission } from '@/lib/adminSession';
import { LotteryDrawsClient } from './LotteryDrawsClient';

// 期次管理(2026-09-11 战役「六合彩修复」T14 从「开奖管理」拆出,D-164):建期 / 本期赔率 / 开盘 /
// 封盘 / 作废。只给 `lottery.manage` —— 与六合彩注单、六合彩配置两页同一把钥匙;平台运营不参与租户开奖。
// ⚠️ 改准入要同步菜单:`test/lotteryAdminSplit.test.ts` 钉着「菜单可见条件 = 本页准入条件」。
export default async function LotteryDrawsPage() {
  const op = await pageGuard('lottery.manage', { side: 'tenant' });
  return <LotteryDrawsClient canManage={hasPermission(op, 'lottery.manage')} />;
}
