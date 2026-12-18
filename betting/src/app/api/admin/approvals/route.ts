import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { hasPermission } from '@/lib/adminSession';
import {
  actionKeyOfRequest, approvableActionKeys, approveRequest, cancelRequest, listApprovals, rejectRequest,
  ApprovalError, type ApprovalTab,
} from '@/lib/approvals';
import { actionLabel, approvePermissionOf } from '@/lib/approvalSpec';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 审批待办的读写口。**一律 tenantOnly** —— 平台不参与租户的审批,这是产品决定
// (2026-08-02 用户拍板「平台不能代批,只能租户自己批」),不是遗漏。
// 守卫钉的是「平台侧没有这个入口」,与别的功能相反。

export async function GET(req: Request) {
  try {
    const { operator } = await adminScope(undefined, { tenantOnly: true });
    const sp = new URL(req.url).searchParams;
    const tab = (sp.get('tab') ?? 'inbox') as ApprovalTab;
    if (!['inbox', 'mine', 'history'].includes(tab)) return jsonError('参数错误');

    // 「我提交的」不要求审批权 —— 提交人本来就该看得到自己那条的结局。
    // 少了这个分支,一个只有提现权限的操作员提交后永远看不到结果,
    // 正是 PRD 要避免的「以为发出去了其实在排队」。
    //
    // **权限按动作判**(T14):批准权限长在每个动作上(`approvePermission`),写死一把的形态是
    // 「新动作配了别的权限,而这一页照旧只认 `approvals.review`」—— 该看的人看不到、不该批的人批得了。
    // 一类都批不了才 403;批得了哪几类交给读侧同一份 `approvableActionKeys` 收敛列表。
    if (tab !== 'mine' && (await approvableActionKeys(operator.tenantId!, operator.id)).length === 0) {
      return jsonError('无权查看审批待办', 403);
    }

    // 分页(2026-09-18 T03):页码原样透传,解析口径只在读侧那一处;总数随 `total` 下发。
    // 筛选(2026-09-22):操作类型 / 提交人原样透传给 listApprovals,合法性校验在读侧那一处做。
    const data = await listApprovals({
      tenantId: operator.tenantId!, tab, operatorId: operator.id, page: sp.get('page'), pageSize: sp.get('pageSize'),
      actionKey: sp.get('actionKey'), requestedBy: sp.get('requestedBy'),
    });
    return jsonOk(data);
  } catch (e) {
    return handleError(e);
  }
}

const actionSchema = z.object({
  action: z.enum(['approve', 'reject', 'cancel']),
  id: z.string(),
  reason: z.string().max(200).optional(),
});

export async function POST(req: Request) {
  try {
    const { operator } = await adminScope(undefined, { tenantOnly: true });
    const parsed = actionSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const { action, id, reason } = parsed.data;
    const tenantId = operator.tenantId!;
    const who = { tenantId, requestId: id, operatorId: operator.id, operatorLabel: operator.email };

    // 撤回是提交人对自己那条的动作,不需要审批权(内核里再按 requestedBy 校验一次)。
    if (action === 'cancel') {
      await cancelRequest(who);
      return jsonOk({ ok: true });
    }

    // 批准 / 驳回**按这张单的动作**判权限(T14)。写死一把的话,T15 给六合彩作废配
    // `lottery.review` 之后,只有 `approvals.review` 的人照样批得动它,而列表里根本不列给他。
    const key = await actionKeyOfRequest(tenantId, id);
    if (!key) return jsonError('申请不存在', 404);
    const need = approvePermissionOf(key);
    if (!hasPermission(operator, need)) {
      return jsonError(`批准「${actionLabel(key)}」需要「${need}」权限`, 403);
    }

    if (action === 'reject') {
      // 差错关单(T4,PRD §4.2「驳回,原因必填」):这一类驳回必须写原因 —— 单子退回「处理中」时,
      // 时间线要能看出「为什么没批」,不许只留一句系统默认的「审批被驳回」。
      // **只改这一类动作**,其余动作驳回仍可不填原因(要不要全局必填是另一件产品事,不在本单)。
      if (key === 'recon.exceptionClose' && !reason?.trim()) {
        return jsonError('驳回「差错关单」必须填写原因');
      }
      await rejectRequest({ ...who, reason });
      return jsonOk({ ok: true });
    }

    const r = await approveRequest(who);
    return jsonOk(r);
  } catch (e) {
    if (e instanceof ApprovalError) return jsonError(e.message, 400);
    return handleError(e);
  }
}
