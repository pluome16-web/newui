import { prisma } from '@/lib/prisma';
import { houseRows, houseAsOf } from '@/lib/dashboardHouse';
import { tenantFilterOf } from '@/lib/adminScope';
import { hasPermission, operatorPermissions, requireOperator } from '@/lib/adminSession';
import { DASHBOARD_PERMISSION, deniedNoticeText, noDashboardLanding, type DeniedSearchParams } from '@/lib/adminDeniedNotice';
import { tenantDashboard } from '@/lib/tenantDashboard';
import { DashboardView } from './DashboardView';
import { DeniedNoticeBar } from './DeniedNoticeBar';
import { HomeNoAccess } from './HomeNoAccess';
import { TenantDashboardView } from './TenantDashboardView';

/**
 * **租户后台首页** —— 2026-08-11 重做的经营概览(`TenantDashboardView`,按原型 v5):
 * 我今天赚了多少、有什么等我处理。
 *
 * 平台那一支已经搬去 `/platform`(跨租户聚合)。两拨人要的东西没有交集,
 * 合在一页必然两边都不好用 —— 现在连地址也分开了。
 *
 * **没有「查看概览」权限的人不再落到英文红屏**(TW2):先判权限,没有就渲染说明页(`HomeNoAccess`),
 * 指给他一个自己能用的入口;判的是 `hasPermission`(与原来 `adminScope` 抛 FORBIDDEN 的**同一个**判定),
 * 有权限的人走下面原来的路径,数据查询与展示一行没动。地址上若带着「被弹回」的原因(`?why=`),
 * 顶部多渲染一条可关闭的提示(`DeniedNoticeBar`);没有参数时不渲染、不占位。
 *
 * 下面那段 `DashboardView` 兜底**不是平台视图**:租户操作员的 `tenantId` 指向一条
 * 查不到的租户行时(数据异常),没有经营概览可算,退回通用计数而不是整页 500。
 */
export default async function TenantDashboardPage({ searchParams }: { searchParams?: DeniedSearchParams }) {
  const operator = await requireOperator();
  const noticeText = deniedNoticeText('tenant', searchParams ?? {});
  const notice = noticeText ? <DeniedNoticeBar text={noticeText} /> : null;

  if (!hasPermission(operator, DASHBOARD_PERMISSION)) {
    const { permissionName, landing } = noDashboardLanding('tenant', operatorPermissions(operator));
    return <>{notice}<HomeNoAccess permissionName={permissionName} landing={landing} /></>;
  }
  // 与 `adminScope('dashboard.view')` 里那一行同一个函数(它已经取过会话,这里不再重查一遍)。
  const tenantFilter = tenantFilterOf(operator);

  if (operator.tenantId) {
    const tenant = await prisma.tenant.findUnique({ where: { id: operator.tenantId } });
    if (tenant) {
      const data = await tenantDashboard(tenant, operator.id);
      return <>{notice}<TenantDashboardView d={data} /></>;
    }
  }

  const [userCount, roundCount, lotteryBetCount, depositCount, pendingWithdrawals, houseAccounts] = await Promise.all([
    prisma.user.count({ where: tenantFilter }),
    prisma.gameRound.count({ where: tenantFilter }),
    prisma.lotteryBet.count({ where: tenantFilter }), // 六合彩注单计入局数(H8)
    prisma.transaction.count({ where: { ...tenantFilter, type: 'DEPOSIT', status: 'COMPLETED' } }),
    prisma.transaction.count({ where: { ...tenantFilter, type: 'WITHDRAWAL', status: 'PENDING' } }),
    prisma.account.findMany({ where: { ...tenantFilter, type: 'HOUSE' } }),
  ]);

  // 口径与 `/platform` 共用 `lib/dashboardHouse` —— 原来两页各写了一遍一模一样的映射,
  // 而各写一遍必然漂(T99-1 就是从平台那一份查出来的)。
  const house = houseRows(houseAccounts);
  const asOf = houseAsOf(houseAccounts);

  return (
    <>
      {notice}
      <DashboardView
        isPlatform={false}
        tenantCount={0}
        userCount={userCount}
        roundCount={roundCount + lotteryBetCount}
        depositCount={depositCount}
        pendingWithdrawals={pendingWithdrawals}
        house={house}
        houseAsOf={asOf}
      />
    </>
  );
}
