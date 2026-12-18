import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { hasPermission } from '@/lib/adminSession';
import { writeAudit } from '@/lib/audit';
import { commitHistoryImport, listHistoryDraws, previewHistoryImport } from '@/lib/lotteryHistory';
import { lotteryHistoryAccess } from '@/lib/lotteryHistorySpec';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 后台 · 六合彩「历史开奖」(2026-09-13 战役「六合彩修复」T15,PRD 2026-09-11-lottery-history-and-rules §3.1.1)。
// GET 列表(服务端分页)· POST 预览 / 确认导入。**租户一律取会话**,不收前端传的租户。
// 权限(Q-F2 = A):读 = 三种六合彩权限任一;写 = `lottery.enter` 或 `lottery.manage` —— 页面不给按钮不算数,
// 直接调写接口同样在这里拒(口径单源 `lotteryHistoryAccess`)。

/** 粘贴原文上限:500 行 × 每行几十个字远用不到;给到这里是为了超过 500 行时仍能回一句「请分批」而不是参数错误。 */
const TEXT_MAX = 200_000;

async function access() {
  const { operator } = await adminScope(undefined, { tenantOnly: true });
  return { operator, ...lotteryHistoryAccess((k) => hasPermission(operator, k)) };
}

export async function GET(req: Request) {
  try {
    const { operator, canRead } = await access();
    if (!canRead) return jsonError('无权限', 403);
    const sp = new URL(req.url).searchParams;
    return jsonOk(await listHistoryDraws(operator.tenantId!, { page: sp.get('page'), pageSize: sp.get('pageSize') }));
  } catch (e) {
    return handleError(e);
  }
}

const bodySchema = z.object({ action: z.enum(['preview', 'import']), text: z.string() });

export async function POST(req: Request) {
  try {
    const { operator, canWrite } = await access();
    if (!canWrite) return jsonError('无权限:导入历史开奖需要「开奖录入」或「期次管理」权限', 403);
    const parsed = bodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return jsonError('参数错误');
    if (parsed.data.text.length > TEXT_MAX) return jsonError('粘贴的内容太长 —— 一批最多 500 行,请分批导入');
    const tid = operator.tenantId!;

    if (parsed.data.action === 'preview') return jsonOk(await previewHistoryImport(tid, parsed.data.text));

    // 确认导入:服务端重新解析、重新判重(不信预览)。有错行整批不导,把新的预览还给页面重画 ——
    // 预览到提交之间可能有人先导了同一批、或建了同一天的期次,运营要看到的是**此刻**的原因。
    const r = await commitHistoryImport(tid, parsed.data.text, operator.email);
    if (!r.imported) return jsonOk({ imported: false, preview: r.preview });
    await writeAudit({
      tenantId: tid, actorLabel: operator.email, action: 'lottery.history.import', targetType: 'LotteryHistoryDraw',
      metadata: { count: r.count, issueFrom: r.range?.from ?? null, issueTo: r.range?.to ?? null },
    });
    return jsonOk({ imported: true, count: r.count, range: r.range });
  } catch (e) {
    return handleError(e);
  }
}
