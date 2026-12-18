import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { getOperator, operatorPermissions } from '@/lib/adminSession';
import { prisma } from '@/lib/prisma';
import { AdminProviders } from '@/app/admin/AdminProviders';
import { AdminTimeProvider } from '@/components/admin/adminTime';
import { reportTzOf } from '@/lib/reportTz';
import { AdminShell } from '@/app/admin/AdminShell';
import { accessVerdict, changePasswordPathOf, homePathOf, loginPathOf, securityPathOf, sideOfOperator, type AdminSide } from '@/lib/adminSides';
import { mustBindTwoFactor } from '@/lib/operatorSecuritySpec';
import { operator2faPolicyFor } from '@/lib/operatorTwoFactorPolicy';
import { deniedRedirectPath } from '@/lib/adminDeniedNotice';

/**
 * **两侧后台共用的根外壳**(平台 `/platform/*` · 租户 `/admin/*`)。
 *
 * 拆地址的时候最容易顺手做的事,是把这段整个复制一份到 `/platform/layout.tsx` ——
 * 那就等于同一套准入判定有了两份实现。它们一定会漂,而漂掉的那一半的失败形态是
 * **准入闸静默失效**(某一侧忘了改,走错门的人照样进得去),没有任何东西会响。
 * 所以两个 layout 都只写「我是哪一侧」这一件事,判定与装配都在这里。
 *
 * 会话是**一套**(用户已定):同一个浏览器一次只能是一个身份。所以「你能不能看这个地址」
 * 完全由 `accessVerdict` 决定 —— 它是纯函数,行为断言在 `test/adminSides.test.ts`。
 */
export async function AdminRootLayout({ side, children }: { side: AdminSide; children: React.ReactNode }) {
  const pathname = headers().get('x-pathname') ?? '';
  const operator = await getOperator();

  // ── 登录页:本侧公开,但**已登录的人不该停在这儿** ──────────────────────
  if (pathname === loginPathOf(side)) {
    if (operator) redirect(homePathOf(sideOfOperator(operator.tenantId)));
    return <AdminProviders>{children}</AdminProviders>;
  }

  const verdict = accessVerdict({ pathname, operatorTenantId: operator ? operator.tenantId : undefined });
  // 未登录 → 去**本侧**登录页;走错门 → 回自己那侧首页(不登出:自己人误点书签是常态)。
  // 走错门的那一支多带一个「为什么」(`?why=side`),首页读回来说一句人话(TW2 #48);
  // `accessVerdict` 的返回值不改,参数在这里拼。未登录那一支去登录页,不带参数。
  if (!verdict.ok) {
    if (verdict.reason === 'wrong-side') {
      redirect(deniedRedirectPath({ side: sideOfOperator(operator!.tenantId), why: 'side' }));
    }
    redirect(verdict.redirectTo);
  }

  // ── 首次登录强制改密(2026-08-27)───────────────────────────────────────
  // `mustChangePassword` = 这个账号的密码是**别人设的**(平台开户时设的、
  // 或管理员重置的)。三条设密码的路径全部置 true,见 `prisma/schema.prisma` 的字段注释。
  //
  // **闸只写在这一处**:两侧 layout 都只声明「我是哪一侧」,判定在这里 ——
  // 复制成两份的失败形态是某一侧忘了改,强制改密静默失效,而没有任何东西会响
  // (这正是本文件顶部注释里已经写过一次的教训)。
  //
  // ⚠️ **这是页面层的闸,不是接口层的**。刻意如此:它要解决的是「平台知道客户的初始口令」,
  // 而解决它靠的是**本人**登录时被逼着改掉,不是防一个已经拿到会话的敌人。
  // 想把它变成接口层的闸,得在 `requireOperator` 上加,那会波及全部 164 条路由 ——
  // 包括改密接口自己(它必须放行),得先想清楚豁免名单怎么维护。
  const changePwdPath = changePasswordPathOf(side);
  if (operator!.mustChangePassword && pathname !== changePwdPath) redirect(changePwdPath);
  // 强制态下这一页**不套外壳**:侧边栏一挂上去,人就能点去别处,强制就成了建议。
  // 非强制态下它是普通的「改密码」页,照常套外壳(后台此前根本没有自助改密入口)。
  if (operator!.mustChangePassword) return <AdminProviders>{children}</AdminProviders>;

  // ── 超管强制绑定两步验证(2026-09-20,战役「风控与审计整改」T36,PRD §3.3)────────
  // 超管能改一切、批一切,却可以只靠一个密码进门。规则:**超管**(`Operator.isSuper` 这一列,
  // 平台超管与租户超管都算)登录后若没开两步验证 → 外壳不渲染,除「我的账号安全」页
  // (退出登录是接口、不受页面闸影响)外一律重定向到那一页,页头写明为什么。
  //
  // **与强制改密同一处闸、同一个形状**(上面那段的注释全部适用):两侧 layout 都只声明「我是哪一侧」,
  // 判定只在这里 —— 复制成两份的失败形态是某一侧忘了改、强制静默失效。
  // **顺序:先改密、后绑 2FA** —— 改密块在强制态下已经 return,走到这里说明密码不是待改的;
  // 顺序反了的话,一个既要改密又要绑 2FA 的超管会被扔到账号安全页,而那一页看不到改密入口。
  // ⚠️ 同样是**页面层**的闸,不拦接口(PRD §10 已接受:与强制改密同形;要搬到接口层得动全部后台接口)。
  // **无宽限期、不进放松管控登记表**。⚠️ 勘误(2026-09-24):原写「无租户级开关 —— 平台级硬规则(PO 定)」,
  // PO 当日推翻:现在有平台总开关 + 每租户覆盖(PRD `2026-09-24-operator-2fa-switch`),关着时不强制。
  // 开关值只经 `operator2faPolicyFor` 取,与登录、账号安全页同一份。
  const securityPath = securityPathOf(side);
  const twoFactorOn = await operator2faPolicyFor(operator!);
  if (mustBindTwoFactor(operator!, twoFactorOn)) {
    if (pathname !== securityPath) redirect(securityPath);
    // 强制态下这一页**不套外壳**:侧边栏一挂上去,人就能点去别处,强制就成了建议(改密页同理)。
    return <AdminProviders>{children}</AdminProviders>;
  }

  const isPlatform = side === 'platform';
  // 后台所有时间按**租户时区**显示(ADR-42 批四)。原来读的是 Node 进程时区,
  // 于是概览页页头写着「按租户时区 UTC+X」而表格里是服务器时间 —— 同一页两个钟。
  //
  // **平台侧固定 UTC**(2026-08-12 用户拍板)。第一版取「最东那个租户的时区」,
  // 那是照搬报表**窗口**的处理 —— 而窗口取最宽是为了不截掉任何租户的整天,
  // **显示钟**要的东西正相反:它必须**稳定**。取最东租户的话,新开一个更东的租户、
  // 或任何一个租户改了时区,平台后台**所有历史时间戳会集体平移**,而没人动过任何数据。
  // UTC 不属于任何租户,也永远不会变;页头写明「时间按 UTC+0 显示」,读的人自己换算。
  const tenantId = operator!.tenantId ?? '';
  const tzOffsetMin = isPlatform ? 0 : await reportTzOf(tenantId);
  const tenantName = isPlatform
    ? '平台运营'
    : (await prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } }))?.name ?? '租户';

  return (
    <AdminProviders>
      <AdminTimeProvider tzOffsetMin={tzOffsetMin}>
        <AdminShell
          email={operator!.email}
          isPlatform={isPlatform}
          isSuper={operator!.isSuper}
          tenantName={tenantName}
          permissions={operatorPermissions(operator!)}
        >
          {children}
        </AdminShell>
      </AdminTimeProvider>
    </AdminProviders>
  );
}
