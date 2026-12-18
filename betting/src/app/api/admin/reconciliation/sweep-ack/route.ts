import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { prisma } from '@/lib/prisma';
import { writeAudit, writeRejectionAudit } from '@/lib/audit';
import { clientIp } from '@/lib/clientIp';
import { findOrBuildSweepException } from '@/lib/sweepVerify';
import { closeWithReview } from '@/lib/reconCloseReview';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { isDomainError } from '@/lib/domainError';

/**
 * 归集验真失败行的运营处置(T35,战役「对账优化」,PRD `docs/prd/2026-09-22-reconciliation-system.md`
 * 第 16 行)。**改经差错服务关单**——旧版一键写 `acknowledgedAt`、不填原因、不经复核、不要第二个人;
 * 现在归集页这颗按钮只是差错台「关闭」入口的一个特化壳:找到(或存量行补建)这条 MISMATCH 对应的
 * D03 差错单,原因收窄到三个判断型原因,交给 `closeWithReview` 走同一套判定(需不需要复核、
 * 严重单双人批准)。`acknowledgedAt` 的写入/清空由 `reconExceptions.ts` 的 `applyClose` /
 * `reopenException` 在同一事务内做——归集页与差错台看到的是同一个事实,这里不再直接写这一列。
 */

// 只许三个**判断型**原因(任务卡第②段第7条):其余已实现凭据核对的证据型原因(已补入账、
// 已冲正…)不适用「验真失败」这个场景——这里从来不是"补一笔账"或"补一个凭证",是人核实过
// 链上情况后做的一个判断。
const SWEEP_ACK_REASONS = ['CONFIRMED_NO_ACTION', 'ESCALATED_TO_TECH', 'CONFIRMED_UNRECOVERABLE'] as const;
const SWEEP_ACK_REASON_LABELS: Record<(typeof SWEEP_ACK_REASONS)[number], string> = {
  CONFIRMED_NO_ACTION: '确认无需处理',
  ESCALATED_TO_TECH: '已转技术处理',
  CONFIRMED_UNRECOVERABLE: '确认不追回',
};

const schema = z.object({
  id: z.string().min(1),
  reason: z.enum(SWEEP_ACK_REASONS, {
    errorMap: () => ({ message: `原因只能是「${Object.values(SWEEP_ACK_REASON_LABELS).join('」「')}」之一` }),
  }),
  note: z.string().trim().min(1, '请填写说明'),
});

export async function POST(req: Request) {
  const ip = clientIp(req.headers) ?? undefined;
  let tenantId = '';
  let actorLabel = '';
  let sweepId = '(unknown)';
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    tenantId = operator.tenantId ?? '';
    actorLabel = operator.email;

    const raw: unknown = await req.json();
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      const message = parsed.error.issues[0]?.message ?? '参数错误';
      const rawId = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).id : undefined;
      await writeRejectionAudit({
        tenantId, actorLabel, action: 'recon.sweepAck', targetType: 'sweepRecord',
        targetId: typeof rawId === 'string' && rawId ? rawId : '(unknown)', reason: message, ip,
      });
      return jsonError(message);
    }
    const { id, reason, note } = parsed.data;
    sweepId = id;

    // 条件全部进 where:别的租户的行 / 不是 MISMATCH —— 都按「找不到」拒,不泄露它处于哪种状态。
    const row = await prisma.sweepRecord.findFirst({ where: { id, tenantId, status: 'MISMATCH' } });
    if (!row) {
      const message = '这笔记录不存在、不是验真失败,或已处置过';
      await writeRejectionAudit({
        tenantId, actorLabel, action: 'recon.sweepAck', targetType: 'sweepRecord', targetId: id, reason: message, ip,
      });
      return jsonError(message, 404);
    }

    const exception = await findOrBuildSweepException(tenantId, row);

    const result = await closeWithReview({
      tenantId, exceptionId: exception.id, reason, note, actor: operator.id, actorLabel,
    });

    await writeAudit({
      tenantId, actorLabel, action: 'recon.sweepAck', targetType: 'sweepRecord', targetId: id,
      metadata: { exceptionId: exception.id, reason, closedDirectly: result.closedDirectly },
    });

    // 一般单(不需要复核)已经关了;严重单已提交复核,`acknowledgedAt` 仍空,
    // 要等另一个人在差错台批准后 `applyReviewedClose` 才会真正写。
    return jsonOk(result.closedDirectly
      ? { acknowledged: true, closedDirectly: true, exceptionId: exception.id }
      : { acknowledged: false, closedDirectly: false, pendingReview: true, exceptionId: exception.id });
  } catch (e) {
    if (e instanceof Error && e.message === 'FORBIDDEN') return jsonError('无权限', 403);
    if (isDomainError(e) && tenantId) {
      // `writeRejectionAudit` 本身尽力而为、绝不抛出(`audit.ts`),不需要再包一层 catch。
      await writeRejectionAudit({
        tenantId, actorLabel, action: 'recon.sweepAck', targetType: 'sweepRecord', targetId: sweepId, reason: e.message, ip,
      });
    }
    return handleError(e);
  }
}
