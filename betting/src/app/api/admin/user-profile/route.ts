import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { tenantById, updateTenantConfig } from '@/lib/tenant';
import { profileConfigOf, ProfileConfigSchema } from '@/lib/profileConfig';
import { previewDistribution, refreshProfiles } from '@/lib/profileRefresh';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { geoDatasetStatus } from '@/lib/geoip';

// 用户画像配置(PRD 2026-07-29 §3.5):读配置+分布 / 保存前预演 / 保存 / 立即重算。
// 全部 settings.manage、租户作用域;配置校验 fail-closed(非法拒绝保存,见 profileConfig)。

async function scopedTenant() {
  const { operator } = await adminScope('settings.manage', { tenantOnly: true });
  const tenant = operator.tenantId ? await tenantById(operator.tenantId) : null;
  if (!tenant) throw Object.assign(new Error('租户不存在'), { status: 404 });
  return { operator, tenant };
}

export async function GET() {
  try {
    const { tenant } = await scopedTenant();
    const { config, invalid } = profileConfigOf(tenant);
    const [bands, lifecycles, freshness] = await Promise.all([
      prisma.user.groupBy({ by: ['valueBand'], where: { tenantId: tenant.id }, _count: true }),
      prisma.user.groupBy({ by: ['lifecycle'], where: { tenantId: tenant.id }, _count: true }),
      prisma.user.aggregate({ where: { tenantId: tenant.id }, _max: { valueBandAt: true } }),
    ]);
    // 地理数据集状态:市场分层因子的「我到底生不生效」信号,配置页据此就地提示。
    const geo = await geoDatasetStatus();
    return jsonOk({
      config,
      geo,
      invalid, // true = 库里存的配置解析失败、正回退默认在跑 —— 前端必须显著提示
      refreshedAt: freshness._max.valueBandAt, // 分布横幅的"档位刷新于"
      distribution: {
        valueBands: Object.fromEntries(bands.map((b) => [b.valueBand, b._count])),
        lifecycles: Object.fromEntries(lifecycles.map((l) => [l.lifecycle, l._count])),
      },
    });
  } catch (e) {
    return handleError(e);
  }
}

const bodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('preview'), config: z.unknown() }),
  z.object({ action: z.literal('save'), config: z.unknown() }),
  z.object({ action: z.literal('recalc') }),
]);

export async function POST(req: Request) {
  try {
    const { operator, tenant } = await scopedTenant();
    const parsed = bodySchema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const body = parsed.data;

    if (body.action === 'recalc') {
      const r = await refreshProfiles(tenant);
      await writeAudit({ tenantId: tenant.id, actorLabel: operator.email, action: 'profile.recalc', targetType: 'tenant', targetId: tenant.id, metadata: { scanned: r.scanned, changed: r.changed } });
      return jsonOk(r);
    }

    // preview / save 都要过同一道校验 —— 预演展示的必须是"保存后会生效的那份"。
    const cfg = ProfileConfigSchema.safeParse(body.config);
    if (!cfg.success) {
      return jsonError(cfg.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join(';'));
    }

    if (body.action === 'preview') {
      const sim = await previewDistribution(tenant, cfg.data);
      return jsonOk(sim);
    }

    // save:行锁读改写(updateTenantConfig,#224 丢更新教训),整体覆盖 profile 键。
    await updateTenantConfig(tenant.id, (c) => { c.profile = cfg.data as unknown as Record<string, unknown>; });
    await writeAudit({ tenantId: tenant.id, actorLabel: operator.email, action: 'profile.config.save', targetType: 'tenant', targetId: tenant.id });
    return jsonOk({ saved: true });
  } catch (e) {
    return handleError(e);
  }
}
