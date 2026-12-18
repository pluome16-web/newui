import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { requirePermission } from '@/lib/adminSession';
import { writeAudit } from '@/lib/audit';
import { ACCOUNT_CURRENCY } from '@/lib/money';
import { configWithoutCustody } from '@/lib/custody';
import { updateTenantConfig } from '@/lib/tenant';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { bumpTenantCache } from '@/lib/tenantCache';
import { buildPlatformConfigAudit, platformConfigView } from '@/lib/platformConfigAudit';

// Platform-delegated config: a super operator edits a SPECIFIC tenant's
// brand / loyalty config (the tenant's own operators use /api/admin/tenant).
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  try {
    await requirePermission('tenants.manage');
    const tenant = await prisma.tenant.findUnique({ where: { id: params.id } });
    if (!tenant) return jsonError('租户不存在', 404);
    // 「AI 说做不到」的条数。**只给数,不给内容**(PRD §3.6,2026-08-08 用户定):
    // 那张表逐行存的是运营亲手打的那句话,平台不看原文,要看明细得找租户要。
    // 这个数对平台的价值是**产品信号** —— 某个租户这个数一直在涨,说明我们缺的机制正被反复要。
    const promoCantDoCount = await prisma.promoCantDo.count({ where: { tenantId: tenant.id } });
    return jsonOk({
      id: tenant.id,
      slug: tenant.slug,
      name: tenant.name,
      defaultCurrency: tenant.defaultCurrency,
      config: configWithoutCustody(tenant.config),
      promoCantDoCount,
    });
  } catch (e) {
    return handleError(e);
  }
}

// Platform configures channel basics only. Operational economics (house edge,
// referral commission, VIP tiers) are tenant-owned and edited in 租户设置.
const schema = z.object({
  name: z.string().min(1).optional(),
  // **只认 USD**(2026-08-27 用户拍板)。`tenant.defaultCurrency` 不驱动任何东西 ——
  // 账本一律 `ACCOUNT_CURRENCY = 'USD'`,放行别的值只会在库里留一个与事实不符的字符串。
  // 界面已不再提交这个字段;留着校验是为了挡住直接打接口的写入。
  defaultCurrency: z
    .literal(ACCOUNT_CURRENCY, { errorMap: () => ({ message: '结算币种目前只支持 USD(USDT/USDC 按 1:1 折算入账)' }) })
    .optional(),
  // **平台不许改租户的「品牌名」与「主题色」**(2026-08-27 用户拍板定归属)。
  // 这两样是**玩家看到的东西**,归租户自己配(它们在租户后台的「基础配置」里)。
  // 平台这边原来也有一份,是重复入口 —— 而重复入口的失败形态是「后写的覆盖先写的,
  // 两边都不知道对方改过」。界面已撤;这里一并拦住,否则撤的只是控件不是能力。
  brandName: z
    .string()
    .optional()
    // ⚠️ **判据必须是「有值才拒」**(`v === undefined` 放行),不能写成 `() => false`:
    // zod 对 `.optional()` 字段**缺席时也会跑 refine**,写死 false 会把「根本没传这个字段」
    // 的正常保存一并拒掉 —— 2026-08-27 实机撞到:两边的保存当场全废,而单测全绿
    // (守卫只检查了提示语在不在)。
    .refine((v) => v === undefined, { message: '品牌名由租户自己配置,平台不代管' }),
  primaryColor: z
    .string()
    .optional()
    // ⚠️ **判据必须是「有值才拒」**(`v === undefined` 放行),不能写成 `() => false`:
    // zod 对 `.optional()` 字段**缺席时也会跑 refine**,写死 false 会把「根本没传这个字段」
    // 的正常保存一并拒掉 —— 2026-08-27 实机撞到:两边的保存当场全废,而单测全绿
    // (守卫只检查了提示语在不在)。
    .refine((v) => v === undefined, { message: '主题色由租户自己配置,平台不代管' }),
});

export async function PUT(req: Request, { params }: { params: { id: string } }) {
  try {
    const operator = await requirePermission('tenants.manage');
    const parsed = schema.safeParse(await req.json());
    // 把 zod 的具体消息透出去 —— 回一句笼统的「参数错误」时,
    // 运营不知道是哪一栏错了(另两条同类路径本来就是透出具体消息的)。
    if (!parsed.success) return jsonError(parsed.error.issues[0].message);
    const d = parsed.data;

    const tenant = await prisma.tenant.findUnique({ where: { id: params.id } });
    if (!tenant) return jsonError('租户不存在', 404);

    // **config 的读改写必须在行锁下**(审查 #224):事务外读整包再整包写,会与
    // 其它写者(租户设置页、promoCutover 的切换/回退开关)互相丢更新 —— 最坏的一种是
    // 把 `promoRulesV2` 静默抹掉(该开关已随双轨退役删除,此处留作丢更新这一类问题的实例)。详见 updateTenantConfig。
    //
    // **改前快照在锁内取**(与租户侧 PUT 同一个做法):锁外先读一次的话,中间夹进来的别人的写入会被算成本次改的,
    // 而审计是最不能撒谎的那张表。
    let cfgBefore: Record<string, unknown> = {};
    let after = await updateTenantConfig(tenant.id, (cfg) => {
      cfgBefore = structuredClone(cfg);
      if (d.brandName !== undefined) cfg.brandName = d.brandName;
      if (d.primaryColor !== undefined) cfg.primaryColor = d.primaryColor;
    });
    if (d.name !== undefined || d.defaultCurrency !== undefined) {
      after = await prisma.tenant.update({
        where: { id: tenant.id },
        data: {
          ...(d.name !== undefined ? { name: d.name } : {}),
          ...(d.defaultCurrency !== undefined ? { defaultCurrency: d.defaultCurrency } : {}),
        },
      });
      await bumpTenantCache().catch(() => {}); // 缓存失效(§3.3)
    }
    // **审计要记改了什么、从多少改到多少**(2026-09-21,T32′):此前只有一行 `tenant.config` + 空 metadata,
    // 平台改了租户什么查不到。差异走租户侧同一个 `diffTenantConfig`(口径抽在纯层 `platformConfigAudit`,含脱敏),
    // 这里只负责把「改前」「改后」两份视图喂进去。名称 / 结算币种是租户表的标量列,改前值取自上面读到的那一行
    // (只有本接口改它们,不参与 config 的丢更新)。
    const meta = buildPlatformConfigAudit(
      platformConfigView({ name: tenant.name, defaultCurrency: tenant.defaultCurrency }, cfgBefore),
      platformConfigView({ name: after.name, defaultCurrency: after.defaultCurrency }, after.config),
    );
    await writeAudit({
      tenantId: operator.tenantId, actorLabel: operator.email,
      action: 'tenant.config', targetType: 'tenant', targetId: tenant.id,
      metadata: meta as unknown as Prisma.InputJsonValue,
    });
    return jsonOk({ updated: true });
  } catch (e) {
    return handleError(e);
  }
}
