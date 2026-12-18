import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { listAdminWithdrawals } from '@/lib/adminWithdrawalList';
// `pendingTargets` 随读侧搬走了;`requireApproval` 仍被写操作(放行/拒绝)用着。
import { requireApproval } from '@/lib/approvals';
import { NextResponse } from 'next/server';
import {
  approveWithdrawal, rejectWithdrawal, markPayoutSent, failPayout, retryStalledPayout, WithdrawalError,
  refundDisputedPayout, repointDisputedPayout, markDisputedPaid, PayoutCandidateError,
} from '@/lib/withdrawals';
import { fromMinorUnits } from '@/lib/money';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { writeRejectionAudit } from '@/lib/audit';
import { tenantById, tenantTzOffsetMin } from '@/lib/tenant';

export async function GET(req: Request) {
  try {
    const { tenantFilter, operator } = await adminScope('withdrawals.view', { tenantOnly: true });
    const sp = new URL(req.url).searchParams;
    // 读侧在 `@/lib/adminWithdrawalList`(2026-08-27 搬出去,页面要服务端直出首屏)。
    // 日期边界按**租户时区**解释(ADR-42)—— 按服务器时区解释会让边界那几笔跑到隔壁那一天。
    const tenant = operator.tenantId ? await tenantById(operator.tenantId) : null;
    return jsonOk(await listAdminWithdrawals({
      tenantFilter, status: sp.get('status'), payout: sp.get('payout'),
      user: sp.get('user'), id: sp.get('id'),
      page: sp.get('page'), pageSize: sp.get('pageSize'),
      from: sp.get('from'), to: sp.get('to'),
      tzOffsetMin: tenant ? tenantTzOffsetMin(tenant) : undefined,
    }));
  } catch (e) {
    return handleError(e);
  }
}

const schema = z.object({
  action: z.enum(['approve', 'reject', 'payout-sent', 'payout-fail', 'payout-retry', 'payout-dispute-refund', 'payout-dispute-confirm', 'payout-dispute-mark-paid']),
  id: z.string(),
  // 上限 300:这段话会被 AI 客服原样转述给玩家,而对方对单个字段值**截断在 300 字符**。
  // 不设上限的话,运营写长了会被从中间切断 —— 被切掉的往往正是「接下来该怎么做」那半句,
  // 而玩家看到的是一句没说完的话。在这里挡住,比在下游截断好:运营当场知道要精简。
  reason: z.string().max(300, '拒绝原因请控制在 300 字以内(超出部分会在客服回复里被截断)').optional(),
  txHash: z.string().optional(),
  ackRisk: z.boolean().optional(), // operator acknowledged a risk-flagged withdrawal
  // 存疑单三个出口(PRD 2026-09-11 payout-disputed)。**逐键声明** —— zod 默认剥掉未声明的键,
  // 漏声明的形态是运营勾了、服务端收到的是 undefined,然后被拒(2026-08-06 同型)。
  attestNoOffTreasury: z.boolean().optional(),
  proof: z.discriminatedUnion('method', [
    z.object({ method: z.literal('onchain'), txHash: z.string().max(200), note: z.string().max(300) }),
    z.object({ method: z.literal('offchain'), ref: z.string().max(200), paidAt: z.string().max(40), payer: z.string().max(200), note: z.string().max(300) }),
  ]).optional(),
});

export async function POST(req: Request) {
  try {
    const { operator: admin, isPlatform } = await adminScope('withdrawals.review', { tenantOnly: true });
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const { action, id, reason, txHash, ackRisk, attestNoOffTreasury, proof } = parsed.data;
    const actorTenantId = admin.tenantId ?? '';

    if (action === 'approve') {
      // ── 审批闸 ────────────────────────────────────────────────────────────
      // 闸关着时 requireApproval 返回 null,下面照旧直接放行(行为与改造前一致)。
      // 闸开着时建一条待审申请并返回 pending —— 前端据此把文案改成「已提交审批」。
      const row = await prisma.transaction.findFirst({ where: { id, ...(isPlatform ? {} : { tenantId: actorTenantId }) }, include: { user: { select: { username: true } } } });
      if (!row) return jsonError('提现单不存在', 404);
      const meta = (row.metadata as Record<string, unknown> | null) ?? {};
      const pending = await requireApproval({
        tenantId: row.tenantId,
        actionKey: 'withdrawal.approve',
        targetId: row.id,
        operatorId: admin.id,
        operatorLabel: admin.email,
        payload: {
          transactionId: row.id,
          username: row.user.username,
          amountCents: row.amount.toString(),
          currency: row.currency,
          network: row.network ?? null,
          riskFlagged: meta.riskReview === true,
          // 风控确认是**提交那一刻的人为确认**,原样固化进 payload。
          // 执行器代传 true = 替人签字;不传则风控单永远执行失败。
          ackRisk: ackRisk === true,
        },
      });
      if (pending) return jsonOk({ pending: true, requiredCount: pending.requiredCount, approverHint: pending.approverHint });

      const r = await approveWithdrawal({ transactionId: id, tenantId: actorTenantId, actorLabel: admin.email, isPlatform, ackRisk });
      return jsonOk({ status: r.status });
    }
    if (action === 'reject') {
      const r = await rejectWithdrawal({ transactionId: id, tenantId: actorTenantId, actorLabel: admin.email, isPlatform, reason });
      return jsonOk({ status: r.status });
    }
    if (action === 'payout-sent') {
      if (!txHash) return jsonError('请填写打款交易哈希');
      await markPayoutSent({ transactionId: id, tenantId: actorTenantId, isPlatform, txHash, actorLabel: admin.email });
      return jsonOk({ ok: true });
    }
    if (action === 'payout-retry') {
      // 重新打款(PRD payout-reliability §3.4):只把 STALLED 单送回队列(计次清零),
      // 之后走全部既有闸(领取原子、防双付探针、签名器预检)—— 不是强制发。
      await retryStalledPayout({ transactionId: id, tenantId: actorTenantId, isPlatform, actorLabel: admin.email });
      return jsonOk({ ok: true });
    }
    // ── 存疑单三个出口(PRD payout-disputed §3.4 / §3.5 / §3.5b)。核对都在服务层,这里只转发。
    if (action === 'payout-dispute-refund') {
      await refundDisputedPayout({ transactionId: id, tenantId: actorTenantId, isPlatform, reason, attestNoOffTreasury, actorLabel: admin.email, actorId: admin.id });
      return jsonOk({ ok: true });
    }
    if (action === 'payout-dispute-confirm') {
      if (!txHash) return jsonError('请填写真实付款的交易哈希');
      await repointDisputedPayout({ transactionId: id, tenantId: actorTenantId, isPlatform, txHash, reason, actorLabel: admin.email });
      return jsonOk({ ok: true });
    }
    if (action === 'payout-dispute-mark-paid') {
      if (!proof) return jsonError('请填写付款证明');
      await markDisputedPaid({ transactionId: id, tenantId: actorTenantId, isPlatform, proof, actorLabel: admin.email, actorId: admin.id });
      return jsonOk({ ok: true });
    }
    // payout-fail: refund a QUEUED payout the operator can't fulfil (gas/error).
    //
    // **原因必填**(T19):这里原来写 `reason ?? '运营标记打款失败'` —— 一个默认值,
    // 于是「空着也照样退款」,事后翻审计只看得到那句谁写的都一样的话。服务层也判一次。
    const failReason = (reason ?? '').trim();
    if (!failReason) {
      await writeRejectionAudit({
        tenantId: isPlatform ? null : actorTenantId, actorLabel: admin.email,
        action: 'payout.fail', targetType: 'transaction', targetId: id,
        reason: '请填写标记打款失败的原因',
      });
      return jsonError('请填写标记打款失败的原因 —— 这笔钱要退回玩家、单子置失败,事后追责只能靠它');
    }
    const ok = await failPayout({ transactionId: id, tenantId: actorTenantId, isPlatform, reason: failReason, actorLabel: admin.email });
    return jsonOk({ ok });
  } catch (e) {
    // 拒绝退回且链上有候选转账:把候选哈希一起回给页面,页面据此直接打开「核实已打款」并预填。
    if (e instanceof PayoutCandidateError) {
      return new NextResponse(JSON.stringify({ ok: false, error: e.message, candidateTxHash: e.candidateTxHash }), { status: 400, headers: { 'content-type': 'application/json' } });
    }
    if (e instanceof WithdrawalError) return jsonError(e.message, 400);
    return handleError(e);
  }
}
