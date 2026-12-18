import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requirePermission } from '@/lib/adminSession';
import { listPlatformTenants } from '@/lib/adminTenantList';
import { hashPassword } from '@/lib/auth';
import { writeAudit } from '@/lib/audit';
import { isValidTzOffsetMin } from '@/lib/tenantTimezone';
import { ACCOUNT_CURRENCY } from '@/lib/money';
import { DEFAULT_ROLE_TEMPLATES, TENANT_SCOPE_PERMISSIONS, TENANT_SUPER_ROLE_NAME } from '@/lib/permissions';
import { ensureTenantGames } from '@/lib/games';
import { configWithoutCustody } from '@/lib/custody';
import { rawTzOffsetMin } from '@/lib/tenant';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { normalizeOperatorEmail } from '@/lib/identitySpec';

export async function GET() {
  try {
    await requirePermission('tenants.manage');
    // 读侧在 `@/lib/adminTenantList`(2026-08-27 搬出去,页面要服务端直出首屏)。
    return jsonOk(await listPlatformTenants());
  } catch (e) {
    return handleError(e);
  }
}

const createSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]+$/, '租户编号只能含小写字母、数字、连字符'),
  name: z.string().min(1),
  // **只认 USD**(2026-08-27 用户拍板)。此前这里放行 6 个币种,而 `tenant.defaultCurrency`
  // **不驱动任何东西** —— 业务层零消费,余额/下注/派彩/账本一律 `ACCOUNT_CURRENCY = 'USD'`。
  // 放行别的值只会让库里存着一个与事实不符的字符串,而界面照着它显示。
  // 玩家充 USDT / USDC 按 1:1 折成 USD 入账(`lib/rates.ts`),折算发生在充值链路,不在这里。
  // ⚠️ 以后要支持别的记账币种,**顺序是先让业务层读得懂 `defaultCurrency`,再放开这里** ——
  // 反过来做就是又造一个假配置面。
  defaultCurrency: z
    .literal(ACCOUNT_CURRENCY, { errorMap: () => ({ message: '结算币种目前只支持 USD(USDT/USDC 按 1:1 折算入账)' }) })
    .optional()
    .default(ACCOUNT_CURRENCY),
  adminEmail: z.string().email('管理员邮箱格式不正确'),
  adminPassword: z.string().min(8, '管理员密码至少 8 位'),
  // **必填**(ADR-42 批五):此前建租户落的是 `config: {}`,于是每个新租户都静默继承
  // 平台默认 UTC+8 —— 开户的人从没被问过这个问题,而它决定这个品牌的「一天」从几点开始,
  // 且**首笔真实充值之后就冻结了**。必填是唯一能保证「有人真的做过这个决定」的做法。
  timezone: z.number().int().refine(isValidTzOffsetMin, '请选择结算时区(UTC+8 是 480,不是 8)'),
});

// Creating a tenant provisions the channel AND its first admin operator (full
// operations role). The tenant admin then adds other role accounts themselves.
export async function POST(req: Request) {
  try {
    const operator = await requirePermission('tenants.manage');
    const parsed = createSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0].message);
    const { slug, name, defaultCurrency, adminPassword, timezone } = parsed.data;
    // 登录键小写(2026-08-29):开户时存原样的话,平台把 `Admin@X.com` 给了客户,
    // 而客户输 `admin@x.com` 登不进去 —— 开户当天就卡住,且提示是「邮箱或密码错误」。
    const adminEmail = normalizeOperatorEmail(parsed.data.adminEmail);

    if (await prisma.tenant.findUnique({ where: { slug } })) return jsonError('该租户编号已存在', 409);
    if (await prisma.operator.findUnique({ where: { email: adminEmail } })) {
      return jsonError('该管理员邮箱已被占用', 409);
    }

    const passwordHash = await hashPassword(adminPassword);

    const { tenant } = await prisma.$transaction(async (tx) => {
      const tenant = await tx.tenant.create({ data: { slug, name, defaultCurrency, config: { timezone } } });

      // Locked system role: all tenant-scope permissions, immutable. The
      // tenant admin is assigned this 超级管理员 role.
      const superRole = await tx.adminRole.create({
        data: { tenantId: tenant.id, name: TENANT_SUPER_ROLE_NAME, permissions: TENANT_SCOPE_PERMISSIONS },
      });

      // Seed the standard role templates too, ready to assign to other operators.
      for (const tpl of DEFAULT_ROLE_TEMPLATES) {
        await tx.adminRole.create({
          data: { tenantId: tenant.id, name: tpl.name, permissions: tpl.permissions },
        });
      }

      // The tenant's first admin gets the 超级管理员 role (and isSuper for the
      // badge): it automatically holds all tenant-scope permissions, incl. ones
      // added later — no per-permission configuration ever needed.
      const admin = await tx.operator.create({
        data: {
          tenantId: tenant.id,
          email: adminEmail,
          passwordHash,
          name: '租户管理员',
          isSuper: true,
          roleId: superRole.id,
          // 这个密码是**平台替客户设的**,平台因此知道它。首次登录强制改掉,
          // 之后平台就不再拥有这个账号的口令(平台也没有任何地方能看回来)。
          mustChangePassword: true,
        },
      });
      return { tenant, admin };
    });

    // Initialize the tenant's game availability (all allowed, none published).
    await ensureTenantGames(tenant.id);

    await writeAudit({
      tenantId: operator.tenantId, actorLabel: operator.email,
      action: 'tenant.create', targetType: 'tenant', targetId: tenant.id,
      metadata: { slug, adminEmail },
    });
    return jsonOk({ id: tenant.id, slug: tenant.slug, adminEmail });
  } catch (e) {
    return handleError(e);
  }
}
