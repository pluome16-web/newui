import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { inflowClaimContext, searchClaimablePlayers } from '@/lib/reconExceptionInflow';
import { submitInflowClaim } from '@/lib/inflowClaim';
import { jsonOk, jsonError, handleError } from '@/lib/api';

/**
 * 不明来款认领给玩家(T12a,战役「对账优化」,D-586)。与 `../claim`(把差错单认领给自己处理)是两件事。
 *
 * · GET  —— 弹窗核对信息(发送方地址 · 交易哈希 · 到账时间 · 金额 / 代币,只读);带 `q` 时附上选玩家的候选(只搜本租户)。
 * · POST —— 提交认领:body 只收「给谁」(`userId`)与「为什么」(`reason`);**金额 / 代币 / 哈希一律由服务端取自差错单链上快照**,
 *   请求里带了也不解析(zod 剥掉未声明字段)。闸与执行在 `inflowClaim.submitInflowClaim`,本路由一行判定都不写。
 * 权限 `recon.manage`;租户只信会话。
 */
export async function GET(req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const tenantId = operator.tenantId!;
    const ctx = await inflowClaimContext(tenantId, params.id);
    if (!ctx) return jsonError('查无此单', 404);
    const q = new URL(req.url).searchParams.get('q') ?? '';
    const players = q.trim() ? await searchClaimablePlayers(tenantId, q) : [];
    return jsonOk({ context: ctx, players });
  } catch (e) {
    return handleError(e);
  }
}

const schema = z.object({
  userId: z.string().min(1, '请选择玩家'),
  reason: z.string().trim().min(1, '请填写认领原因').max(500),
});

export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? '参数错误');
    const outcome = await submitInflowClaim(
      { tenantId: operator.tenantId!, operatorId: operator.id, actorLabel: operator.email },
      { exceptionId: params.id, userId: parsed.data.userId, reason: parsed.data.reason },
    );
    if (outcome.pending) {
      // 与全站「pending: true」约定一致(见 deposit.manualCredit / 差错单复核等提交点)。
      return jsonOk({
        pending: true, approvalId: outcome.approvalId, requiredCount: outcome.requiredCount,
        approverHint: outcome.approverHint, overLimit: outcome.overLimit,
      });
    }
    const r = outcome.result;
    return jsonOk({
      pending: false, credited: true, orderId: r.orderId, usdCents: r.usdCents, recovered: r.recovered,
      closed: r.closed, closeError: r.closeError ?? null, exceptionStatus: r.exceptionStatus,
    });
  } catch (e) {
    return handleError(e);
  }
}
