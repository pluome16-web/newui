import { prisma } from '@/lib/prisma';
import { houseRows, houseAsOf } from '@/lib/dashboardHouse';
import { tenantFilterOf } from '@/lib/adminScope';
import { hasPermission, operatorPermissions, requireOperator } from '@/lib/adminSession';
import { DASHBOARD_PERMISSION, deniedNoticeText, noDashboardLanding, type DeniedSearchParams } from '@/lib/adminDeniedNotice';
import { DashboardView } from '@/app/admin/DashboardView';
import { DeniedNoticeBar } from '@/app/admin/DeniedNoticeBar';
import { HomeNoAccess } from '@/app/admin/HomeNoAccess';

/**
 * **平台后台首页** —— 跨租户聚合(几个租户、总量多少)。
 *
 * 原来这一页与租户概览共用 `/admin`,靠页面内一个 `if (isPlatform)` 分岔。
 * 拆地址之后两拨人各有自己的入口,所以这里**只剩平台那一支** ——
 * 分岔留在页面里的话,下一个改租户概览的人仍然要绕开一段与他无关的代码。
 *
 * **没有「查看概览」权限的平台角色不再落到英文红屏**(TW2):先判权限,没有就渲染说明页(`HomeNoAccess`,两侧共用);
 * 判的是 `hasPermission`(与原来 `adminScope` 抛 FORBIDDEN 的同一个判定),有权限的人数据查询与展示一行没动。
 * 地址上带 `?why=` 时顶部多一条可关闭的提示(平台账号走进租户页被弹回时用),没有参数不渲染、不占位。
 *
 * 展示组件 `DashboardView` **不拆**(PRD §3.3):拆的是「这一页给谁看、怎么组装」,
 * 不是「这个数怎么算、长什么样」。
 */
export default async function PlatformDashboardPage({ searchParams }: { searchParams?: DeniedSearchParams }) {
  const operator = await requireOperator();
  const noticeText = deniedNoticeText('platform', searchParams ?? {});
  const notice = noticeText ? <DeniedNoticeBar text={noticeText} /> : null;

  if (!hasPermission(operator, DASHBOARD_PERMISSION)) {
    const { permissionName, landing } = noDashboardLanding('platform', operatorPermissions(operator));
    return <>{notice}<HomeNoAccess permissionName={permissionName} landing={landing} /></>;
  }
  // 与 `adminScope('dashboard.view')` 里那一行同一个函数(它已经取过会话,这里不再重查一遍)。
  const tenantFilter = tenantFilterOf(operator);

  const [userCount, roundCount, lotteryBetCount, depositCount, pendingWithdrawals, houseAccounts, tenantCount] = await Promise.all([
    prisma.user.count({ where: tenantFilter }),
    prisma.gameRound.count({ where: tenantFilter }),
    prisma.lotteryBet.count({ where: tenantFilter }), // 六合彩注单计入局数(H8)
    prisma.transaction.count({ where: { ...tenantFilter, type: 'DEPOSIT', status: 'COMPLETED' } }),
    prisma.transaction.count({ where: { ...tenantFilter, type: 'WITHDRAWAL', status: 'PENDING' } }),
    prisma.account.findMany({ where: { ...tenantFilter, type: 'HOUSE' } }),
    prisma.tenant.count(),
  ]);

  // 口径在 `lib/dashboardHouse`(纯层,有单测)。**平台身份下这里是每租户各一行** ——
  // 按币种合计后才是「平台盈亏」,不合计的话三个租户就是三行、全都写着「USD」(T99-1)。
  const house = houseRows(houseAccounts);
  const asOf = houseAsOf(houseAccounts);

  return (
    <>
      {notice}
      <DashboardView
        isPlatform
        tenantCount={tenantCount}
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
