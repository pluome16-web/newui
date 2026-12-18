import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { writeAudit, writePendingApprovalAudit, writeRejectionAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { saveTenantConfigWithRelaxGate } from '@/lib/relaxGate';
import { ControlRelaxError, relaxSummaryText } from '@/lib/controlRelaxSpec';
import { normalizeUsername } from '@/lib/identitySpec';
import { demoModeCfg } from '@/lib/demoModeConfig';
import { summarizeChanges } from '@/lib/configAudit';
import { DomainError } from '@/lib/domainError';

// 演示模式后台(PRD `2026-09-23-mobile-demo-panel` §3.4)。**`Tenant.config.demoMode` 的唯一写入口。**
// 运营填的是玩家**用户名**,这里解析成 userId 存 —— 存 id 不存名字:玩家改名后槽位不该悄悄指向别人。
// 查不到 / 不是本租户玩家 / 不是 ACTIVE 一律拒并说明哪一格不对(失败信号要到人)。

/** 保存被拒(哪一格的账号不对)。走 `DomainError`:原因原样给运营看,不进服务器错误率。 */
class DemoModeSaveError extends DomainError {}

const slotSchema = z.string().trim().max(64).optional().nullable();
const schema = z.object({ enabled: z.boolean(), slot1: slotSchema }).strict();

async function usernameOf(tenantId: string, id: string | null): Promise<string | null> {
  if (!id) return null;
  const u = await prisma.user.findFirst({ where: { id, tenantId }, select: { username: true } });
  return u?.username ?? null;
}

export async function GET() {
  try {
    const { operator } = await adminScope('settings.manage', { tenantOnly: true });
    const tenantId = operator.tenantId!;
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { config: true } });
    const c = demoModeCfg(tenant?.config);
    return jsonOk({ enabled: c.enabled, slot1: await usernameOf(tenantId, c.slot1UserId) });
  } catch (e) {
    return handleError(e);
  }
}

export async function PUT(req: Request) {
  try {
    const { operator } = await adminScope('settings.manage', { tenantOnly: true });
    const tenantId = operator.tenantId!;
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return jsonError('参数错误');
    const d = parsed.data;

    const resolve = async (label: string, raw: string | null | undefined): Promise<string | null> => {
      const name = raw ? normalizeUsername(raw) : '';
      if (!name) return null;
      const u = await prisma.user.findFirst({ where: { tenantId, username: name }, select: { id: true, role: true, status: true } });
      if (!u) throw new DemoModeSaveError(`${label}:本站没有用户名为「${name}」的玩家`);
      if (u.role !== 'PLAYER') throw new DemoModeSaveError(`${label}:「${name}」不是玩家账号`);
      if (u.status !== 'ACTIVE') throw new DemoModeSaveError(`${label}:「${name}」已被停用或封禁`);
      return u.id;
    };
    // 修订一(PRD §11):只有一个演示账号;存量的 `slot2UserId` 随这次保存一起清掉(不再读,留着只会让人以为还有第二个号)。
    const slot1UserId = await resolve('演示账号', d.slot1);
    if (d.enabled && !slot1UserId) return jsonError('打开演示模式前,先填一个演示账号');

    // 走共用的「放松管控」保存壳(与托管页、租户配置页同一个):打开演示模式在 `configAudit.GATES` 里登记为放松项,
    // 审批闸开着时这一下会转成审批单、这一刻并不真的开 —— 自己另写一条直写的话就是绕过审批的后门。
    const mutate = (cfg: Record<string, unknown>) => { cfg.demoMode = { enabled: d.enabled, slot1UserId }; };
    const r = await saveTenantConfigWithRelaxGate({ tenantId, operator, mutate }).catch(async (e: unknown) => {
      if (e instanceof ControlRelaxError) {
        await writeRejectionAudit({ tenantId, actorLabel: operator.email, action: 'demo_mode.update', targetType: 'tenant', targetId: tenantId, reason: e.message });
      }
      throw e;
    });
    const weakened = r.weakenedApplied;
    await writeAudit({
      tenantId, actorLabel: operator.email, action: 'demo_mode.update', targetType: 'tenant', targetId: tenantId,
      metadata: {
        summary: summarizeChanges(r.changes), changes: r.changes,
        ...(weakened.length > 0 ? { weakened: true, weakenedPaths: weakened.map((w) => w.path), weakenedLabels: weakened.map((w) => w.label) } : {}),
      } as unknown as Prisma.InputJsonValue,
    });
    if (r.submitted) {
      await writePendingApprovalAudit({
        tenantId, actorLabel: operator.email, action: 'demo_mode.update', targetType: 'tenant', targetId: tenantId,
        approvalId: r.submitted.id, requiredCount: r.submitted.requiredCount,
        metadata: { weakened: true, weakenedPaths: r.pending.map((i) => i.path), summary: relaxSummaryText(r.pending) },
      });
    }
    // 形状与租户配置保存接口一致 —— 页面用共用的 `notifyTenantSave` 提示(转审批时不会说「已开启」)。
    const view = demoModeCfg((await prisma.tenant.findUnique({ where: { id: tenantId }, select: { config: true } }))?.config);
    return jsonOk({
      enabled: view.enabled,
      applied: r.changes.map((c) => c.path),
      pendingApproval: r.submitted
        ? { id: r.submitted.id, requiredCount: r.submitted.requiredCount, approverHint: r.submitted.approverHint,
            items: r.pending.map((i) => ({ path: i.path, label: i.label, from: i.from, to: i.to })) }
        : null,
    });
  } catch (e) {
    return handleError(e);
  }
}
