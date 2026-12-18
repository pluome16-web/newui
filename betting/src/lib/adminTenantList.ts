import 'server-only';
import { prisma } from './prisma';
import { configWithoutCustody } from './custody';
import { rawTzOffsetMin } from './tenant';

/**
 * 平台租户列表的**读侧**。2026-08-27 从 `api/admin/tenants/route.ts` 的 GET 里原样搬出来
 * (平台租户页要服务端直出首屏,而服务端组件不能 HTTP 调自己的接口)。**只有一份实现**。
 *
 * 日期与 BigInt 不在这里转 —— 调用方页面统一过 `toJsonSafe`。
 */
export async function listPlatformTenants() {

    const tenants = await prisma.tenant.findMany({
      orderBy: { createdAt: 'desc' },
      include: { _count: { select: { users: true } }, domains: true },
    });
    // 开通时创建的那个管理员账号。**取自开户审计,不查 Operator 表**(2026-08-14 用户拍板)。
    //
    // 为什么绕这一道:平台与租户的账号体系是**刻意完全隔离**的 —— `accountScope` 让每个组织
    // 只看得见自己的算子,平台看不到租户的人员名单,这是设计,不是缺陷。
    // 而运营真正要的那个答案不是「租户现在有哪些账号」,是「我开户时给的是哪个邮箱」——
    // 那是**平台自己做过的事**,记在自己的审计里。查审计既答得上,又不用碰隔离边界。
    // 一条查询出全表(tenant.create 的行数 = 建过的租户数,天然很小)。
    // 「已上架游戏数」—— 开张判定的第二个输入(`tenantLaunch.ts`)。
    // **一次 groupBy 出全表**,不按租户各查一次:租户数虽小,但 N+1 是会长大的形状。
    const publishedByTenant = new Map<string, number>();
    for (const g of await prisma.tenantGame.groupBy({
      by: ['tenantId'], where: { published: true }, _count: { _all: true },
    })) {
      publishedByTenant.set(g.tenantId, g._count._all);
    }
    // 「已授权数」—— 开张判定的第三个输入(2026-08-27 起新租户默认一款都没授权)。
    // 同样一次 groupBy 出全表,不按租户各查一次。
    const allowedByTenant = new Map<string, number>();
    for (const g of await prisma.tenantGame.groupBy({
      by: ['tenantId'], where: { allowed: true }, _count: { _all: true },
    })) {
      allowedByTenant.set(g.tenantId, g._count._all);
    }

    const initialAdmin = new Map<string, string>();
    for (const row of await prisma.auditLog.findMany({
      where: { action: 'tenant.create', targetType: 'tenant' },
      select: { targetId: true, metadata: true },
      orderBy: { createdAt: 'asc' },
    })) {
      const email = (row.metadata as Record<string, unknown> | null)?.adminEmail;
      // 最早那条为准(同一租户理论上只有一条;真出现重复时,后来的不该盖掉开户那次)
      if (row.targetId && typeof email === 'string' && !initialAdmin.has(row.targetId)) {
        initialAdmin.set(row.targetId, email);
      }
    }

    return {
      tenants: tenants.map((t) => ({
        id: t.id,
        slug: t.slug,
        name: t.name,
        status: t.status,
        defaultCurrency: t.defaultCurrency,
        userCount: t._count.users,
        domains: t.domains.map((d) => d.host),
        // 租户详情页的「开通时间」读它 —— 不返回的话那一格永远是「—」(展示位有、数据没有)
        createdAt: t.createdAt,
        // 结算时区(ADR-42)。**返回原始值**:null = 开户时没人选,当前按平台默认在跑。
        // 兜底成 480 的话,「运营选了 UTC+8」与「没人选过」在界面上长得一模一样,
        // 而后者才是需要平台跟进的那一批(批五之前建的存量租户)。
        timezone: rawTzOffsetMin(t.config),
        // **历史事实**:开通那一刻登记的管理员邮箱,不是"这个租户现在的账号列表"。
        // 查不到 = 开通记录不在审计里(早期建的租户),前端要如实说,不能显示成空白。
        initialAdminEmail: initialAdmin.get(t.id) ?? null,
        // 开张就绪的两个输入(判定本身在 `tenantLaunch.ts`,三处共用一份)。
        publishedGames: publishedByTenant.get(t.id) ?? 0,
        allowedGames: allowedByTenant.get(t.id) ?? 0,
        config: configWithoutCustody(t.config),
      })),
    };
}
