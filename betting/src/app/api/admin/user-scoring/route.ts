import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { tenantById, updateTenantConfig } from '@/lib/tenant';
import { scoringConfigOf, ScoringConfigSchema } from '@/lib/scoringConfig';
import { scoringOverview, previewDistribution, l4Queue } from '@/lib/scoringView';
import { refreshScores } from '@/lib/scoringEngine';
import { buildReferenceDists } from '@/lib/scoringReferenceDist';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 高级权重打分项 · 客户评级(PRD 2026-09-14-advanced-scoring)。
// 读配置+总览 / 保存前预演 / 保存 / 立即重算 / 重建参考分布 / L4 人工审核。
// 全部 settings.manage、租户作用域;配置校验 fail-closed(非法拒绝保存)。

async function scopedTenant() {
  const { operator } = await adminScope('settings.manage', { tenantOnly: true });
  const tenant = operator.tenantId ? await tenantById(operator.tenantId) : null;
  if (!tenant) throw Object.assign(new Error('租户不存在'), { status: 404 });
  return { operator, tenant };
}

export async function GET() {
  try {
    const { tenant } = await scopedTenant();
    const { config, invalid } = scoringConfigOf(tenant);
    const [overview, queue] = await Promise.all([
      scoringOverview(tenant),
      l4Queue(tenant.id),
    ]);
    return jsonOk({
      config,
      invalid, // true = 库里存的配置解析失败、正回退默认在跑 —— 前端必须显著提示
      overview,
      l4Queue: queue,
    });
  } catch (e) {
    return handleError(e);
  }
}

const bodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('preview'), config: z.unknown() }),
  z.object({ action: z.literal('save'), config: z.unknown() }),
  z.object({ action: z.literal('recalc') }),
  z.object({ action: z.literal('rebuild-dist') }),
  z.object({ action: z.literal('approve-l4'), userId: z.string().min(1) }),
]);

export async function POST(req: Request) {
  try {
    const { operator, tenant } = await scopedTenant();
    const parsed = bodySchema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const body = parsed.data;

    if (body.action === 'recalc') {
      // force:运营改完权重要能当场看到结果,不受「今天已经算过」那道闸拦。
      const r = await refreshScores(tenant, new Date(), { force: true });
      await writeAudit({
        tenantId: tenant.id, actorLabel: operator.email, action: 'scoring.recalc',
        targetType: 'tenant', targetId: tenant.id,
        metadata: { scored: r.scored, observing: r.observing, shadow: r.shadow },
      });
      return jsonOk(r);
    }

    if (body.action === 'rebuild-dist') {
      const r = await buildReferenceDists(tenant);
      await writeAudit({
        tenantId: tenant.id, actorLabel: operator.email, action: 'scoring.dist.rebuild',
        targetType: 'tenant', targetId: tenant.id,
        metadata: { version: r.version, sampleSize: r.sampleSize, insufficient: r.insufficient },
      });
      if (r.insufficient) {
        return jsonError(`样本不足(合格玩家 ${r.sampleSize} 人),分布未重建 —— 该租户继续影子运行`);
      }
      return jsonOk(r);
    }

    if (body.action === 'approve-l4') {
      // 只动本租户自己的行;`updateMany` + 双重作用域,防止拿别租户的 userId 过来。
      const done = await prisma.userScore.updateMany({
        where: { tenantId: tenant.id, userId: body.userId, candidateTier: 'L4', l4Approved: false },
        data: { l4Approved: true, l4ApprovedAt: new Date(), l4ApprovedBy: operator.id },
      });
      if (done.count === 0) return jsonError('这个玩家不在待审队列里(可能已审过,或候选档已经不是 L4)');
      await writeAudit({
        tenantId: tenant.id, actorLabel: operator.email, action: 'scoring.l4.approve',
        targetType: 'user', targetId: body.userId,
      });
      // ⚠️ 审核只放行闸,**不当场改生效档** —— 生效档归月度评审。
      // 在这里顺手改的话,「生效等级只在评审时变」这条口径就有了第二个写入点。
      return jsonOk({ approved: true });
    }

    // preview / save 走同一道校验 —— 预演展示的必须是「保存后会生效的那份」。
    const cfg = ScoringConfigSchema.safeParse(body.config);
    if (!cfg.success) {
      return jsonError(cfg.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join(';'));
    }

    if (body.action === 'preview') {
      return jsonOk(await previewDistribution(tenant, cfg.data));
    }

    // save:行锁读改写(updateTenantConfig),整体覆盖 scoring 键。
    // **不深合并** —— 半份配置的歧义比覆盖更难查。
    await updateTenantConfig(tenant.id, (c) => {
      c.scoring = cfg.data as unknown as Record<string, unknown>;
    });
    await writeAudit({
      tenantId: tenant.id, actorLabel: operator.email, action: 'scoring.config.save',
      targetType: 'tenant', targetId: tenant.id,
    });
    return jsonOk({ saved: true });
  } catch (e) {
    return handleError(e);
  }
}
