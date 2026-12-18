import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { claimException, reassignException } from '@/lib/reconExceptions';
import { closeWithReview } from '@/lib/reconCloseReview';
import { isDomainError } from '@/lib/domainError';
import { jsonOk, jsonError, handleError } from '@/lib/api';

/**
 * 差错台批量操作(T4,任务卡第②段第 4 条)。**只许同维度同细类**——不满足整批拒绝并说明;
 * 满足则逐张调单张函数(`reconExceptions.ts` / `reconCloseReview.closeWithReview`,
 * 不在这里另写一遍判定),逐张返回结果,部分成功如实说出来。
 *
 * 一次批量上限 50 张——与批量操作常见量级一致(游戏批量上下架是"筛选全集"没有这个顾虑,
 * 但这里是逐张调用事务且要逐张回显结果,给一个安全上限防止运营一次勾几千张卡死请求)。
 */
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('claim'), ids: z.array(z.string().min(1)).min(1).max(50) }),
  z.object({
    action: z.literal('reassign'), ids: z.array(z.string().min(1)).min(1).max(50),
    newAssigneeId: z.string().min(1),
  }),
  z.object({
    action: z.literal('close'), ids: z.array(z.string().min(1)).min(1).max(50),
    reason: z.string().min(1), note: z.string().min(1),
  }),
]);

interface BulkItemResult { id: string; ok: boolean; message: string; status?: string }

export async function POST(req: Request) {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const tenantId = operator.tenantId!;
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? '参数错误');
    const { action, ids } = parsed.data;
    const uniqueIds = Array.from(new Set(ids));

    const rows = await prisma.reconException.findMany({
      where: { id: { in: uniqueIds }, tenantId }, select: { id: true, dimension: true, kind: true },
    });
    const found = new Map(rows.map((r) => [r.id, r]));
    const missing = uniqueIds.filter((id) => !found.has(id));
    if (missing.length > 0) {
      return jsonError(`${missing.length} 张单号不存在或不属于本租户,整批已拒绝`);
    }
    const dimensions = new Set(rows.map((r) => r.dimension));
    const kinds = new Set(rows.map((r) => r.kind));
    if (dimensions.size > 1 || kinds.size > 1) {
      return jsonError(`批量操作要求所选单同维度同细类(当前维度 ${dimensions.size} 种、细类 ${kinds.size} 种),整批已拒绝`);
    }

    const results: BulkItemResult[] = [];
    for (const id of uniqueIds) {
      try {
        if (action === 'claim') {
          const row = await claimException({ tenantId, exceptionId: id, actor: operator.id, actorLabel: operator.email });
          results.push({ id, ok: true, message: '已认领', status: row.status });
        } else if (action === 'reassign') {
          const row = await reassignException({
            tenantId, exceptionId: id, actor: operator.id, actorLabel: operator.email,
            newAssigneeId: parsed.data.newAssigneeId,
          });
          results.push({ id, ok: true, message: '已转派', status: row.status });
        } else {
          const result = await closeWithReview({
            tenantId, exceptionId: id, actor: operator.id, actorLabel: operator.email,
            reason: parsed.data.reason, note: parsed.data.note,
          });
          results.push({
            id, ok: true, status: result.exception.status,
            message: result.closedDirectly ? '已关闭' : '已提交复核,进入待复核',
          });
        }
      } catch (e) {
        results.push({ id, ok: false, message: isDomainError(e) ? e.message : '处理失败' });
      }
    }
    const failed = results.filter((r) => !r.ok).length;
    return jsonOk({ results, succeeded: results.length - failed, failed });
  } catch (e) {
    return handleError(e);
  }
}
