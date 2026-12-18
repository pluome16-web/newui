import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { hasPermission } from '@/lib/adminSession';
import { writeAudit } from '@/lib/audit';
import { deleteHistoryDraw, updateHistoryDraw } from '@/lib/lotteryHistory';
import { lotteryHistoryAccess } from '@/lib/lotteryHistorySpec';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 后台 · 六合彩「历史开奖」单条:PUT 编辑(改日期重算生肖年、重跑判重)· DELETE 删除。
// 写权限 = `lottery.enter` 或 `lottery.manage`(不走审核:不触发结算、不动钱,D-166 ⑤)。每次改 / 删留审计。

async function writer() {
  const { operator } = await adminScope(undefined, { tenantOnly: true });
  return { operator, canWrite: lotteryHistoryAccess((k) => hasPermission(operator, k)).canWrite };
}

// 号码的取值范围、互不相同由纯层 `validateHistoryTokens` 判(与粘贴导入同一段),这里只校验形状。
const editSchema = z.object({
  issue: z.string(),
  drawDate: z.string(),
  normals: z.array(z.number().int()).length(6),
  special: z.number().int(),
});

const snap = (r: { issue: string; drawDate: string; drawNumbers: number[]; specialNumber: number; zodiacYear: string }) => ({
  issue: r.issue, drawDate: r.drawDate, normals: r.drawNumbers, special: r.specialNumber, zodiacYear: r.zodiacYear,
});

export async function PUT(req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator, canWrite } = await writer();
    if (!canWrite) return jsonError('无权限:修改历史开奖需要「开奖录入」或「期次管理」权限', 403);
    const parsed = editSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return jsonError('参数错误');
    const tid = operator.tenantId!;
    const r = await updateHistoryDraw(tid, params.id, parsed.data, operator.email);
    await writeAudit({
      tenantId: tid, actorLabel: operator.email, action: 'lottery.history.update', targetType: 'LotteryHistoryDraw', targetId: r.after.id,
      metadata: { before: snap(r.before), after: snap(r.after) },
    });
    return jsonOk({ id: r.after.id, zodiacYear: r.after.zodiacYear });
  } catch (e) {
    return handleError(e);
  }
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator, canWrite } = await writer();
    if (!canWrite) return jsonError('无权限:删除历史开奖需要「开奖录入」或「期次管理」权限', 403);
    const tid = operator.tenantId!;
    const row = await deleteHistoryDraw(tid, params.id);
    await writeAudit({
      tenantId: tid, actorLabel: operator.email, action: 'lottery.history.delete', targetType: 'LotteryHistoryDraw', targetId: row.id,
      metadata: snap(row),
    });
    return jsonOk({ id: row.id });
  } catch (e) {
    return handleError(e);
  }
}
