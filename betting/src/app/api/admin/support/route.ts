import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { tenantById, updateTenantConfig } from '@/lib/tenant';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { supportConfigView, isSupportEnabled, applySupportConfigPatch } from '@/lib/supportIntegration';
import { dataApiConfigView, applyDataApiPatch } from '@/lib/supportDataApi';
import { encryptSecret } from '@/lib/secretBox';
import { writeAudit } from '@/lib/audit';

// 租户的 AI 客服接入配置(PRD 2026-08-10 §3.1)。
//
// **只有租户自带,平台不提供默认** —— 与邮件、大模型凭据同口径:一个 betting-saas
// 品牌对应 ai-support 那边的一个租户,密钥是那一对一关系的凭据,平台代持没有意义。
// 所以是 `tenantOnly`。
//
// **读侧永不返回密钥**:`supportConfigView` 只给「已配置 / 未配置」。

async function viewFor(tenantId: string) {
  const tenant = await tenantById(tenantId);
  if (!tenant) throw new Error('租户不存在');
  return {
    ...supportConfigView(tenant),
    // 「开关打开」不等于「玩家真能用」—— 四项缺一就零注入。
    // 这个布尔是配置页那条警示的唯一判据,不在前端重算(重算 = 界面说能用而实际不注入)。
    ready: isSupportEnabled(tenant),
    // 业务数据接口(档二):密钥即总开关,同样只报「配没配」。
    dataApiConfigured: dataApiConfigView(tenant).secretConfigured,
  };
}

export async function GET() {
  try {
    const { operator } = await adminScope('settings.manage', { tenantOnly: true });
    return jsonOk(await viewFor(operator.tenantId!));
  } catch (e) {
    return handleError(e);
  }
}

const schema = z.object({
  enabled: z.boolean(),
  origin: z.string().max(300),
  slug: z.string().max(100),
  supportTenantId: z.string().max(100),
  // 留空 = 保持原值(改开关不必重输密钥);清空要显式勾 clearSecret。
  secret: z.string().max(400).optional(),
  clearSecret: z.boolean().optional(),
  // 业务数据接口的密钥(档二)。与上面同一纪律:留空 = 不改,清空要显式勾。
  dataApiSecret: z.string().max(400).optional(),
  clearDataApiSecret: z.boolean().optional(),
});

export async function POST(req: Request) {
  try {
    const { operator } = await adminScope('settings.manage', { tenantOnly: true });
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0].message);
    const body = parsed.data;
    const tenantId = operator.tenantId!;

    // 写入走 `updateTenantConfig` 的锁内读改写 —— `Tenant.config` 是一个整包 jsonb,
    // 有多个互不知情的写者,事务外读改写会丢更新(审查 #224)。
    await updateTenantConfig(tenantId, (cfg) => {
      applySupportConfigPatch(cfg, body);
      // 同一次锁内读改写里一起落 —— 分两次 update 会丢更新(审查 #224 的同款坑)。
      applyDataApiPatch(
        cfg,
        { secret: body.dataApiSecret, clearSecret: body.clearDataApiSecret },
        encryptSecret,
      );
    });

    await writeAudit({
      tenantId,
      actorLabel: operator.email,
      action: 'support.config.saved',
      targetType: 'tenant',
      targetId: tenantId,
      // **密钥不进审计**,地址也只落主机名 —— 审计回答的是「谁什么时候改了配置」,不是配置的值。
      metadata: {
        enabled: body.enabled,
        host: safeHost(body.origin),
        slug: body.slug,
        secretChanged: !!body.secret?.trim() || body.clearSecret === true,
        dataApiSecretChanged: !!body.dataApiSecret?.trim() || body.clearDataApiSecret === true,
      },
    });

    return jsonOk(await viewFor(tenantId));
  } catch (e) {
    if (e instanceof Error && e.message.includes('被拒绝')) return jsonError(e.message, 400);
    return handleError(e);
  }
}

/** 审计里只留主机名。整条地址进审计的话,以后加了查询参数形态就可能把凭据带进去。 */
function safeHost(raw: string): string {
  try { return new URL(raw).host; } catch { return ''; }
}
