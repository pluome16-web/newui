import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { writeRejectionAudit } from '@/lib/audit';
import { reverseDeposit, DepositError } from '@/lib/deposits';
import { submitManualDeposit, requerySgpayDeposit } from '@/lib/manualDeposit';
import { ApprovalError } from '@/lib/approvals';
import { prisma } from '@/lib/prisma';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { clientIp } from '@/lib/clientIp';

const schema = z.object({
  action: z.enum(['credit', 'reverse', 'sgpayRequery']),
  reason: z.string().optional(),
  // 确认到账(法币):运营填的**实到金额**,不填 = 下单金额。加密单不用它。
  receivedAmount: z.string().optional(),
  // 确认到账(加密):**链上交易哈希必填**(不再用 `manual_<id>` 占位),由人工入账入口校验。
  txHash: z.string().optional(),
})
  // **冲正必须填原因**(2026-08-12 盘点查出)。冲正是从玩家账上把钱扣回去的动作,
  // 与「驳回提现原因必填」「调整余额原因必填」是同一条判据 —— 这一处此前没数到:
  // 原因可空、纯空白也过,而事后追责唯一能问的就是它。
  // `trim()` 非空:只在前端拦等于没拦。
  .refine((d) => d.action !== 'reverse' || (d.reason ?? '').trim().length > 0,
    { path: ['reason'], message: '冲正必须填写原因 —— 这是从玩家账上扣回资金的动作,事后追责只能靠它' });

// ── 被拒的冲正 / 参数不合法也留痕(2026-09-19,T17)──────────────────────────────────
// 成功的那条审计由冲正函数在**自己的事务内**写(`audit` 参数,写不进去 → 冲正整体回滚);
// 这里写的是**被拒**的那一条:`deposit.<动作>.rejected`,`rejectReason` 是给运营看的原因原文。
// 事务外尽力而为(`writeRejectionAudit` 吞掉自己的失败),拒绝本身的状态码与文案一字不变。
// 覆盖不到的一种:`adminScope('deposits.review')` 那道入口权限在拿到操作员身份之前就抛,这一层没有身份可记,不硬造。
//
// T11(2026-09-19):**确认到账与反查**的被拒留痕搬进了人工入账入口(`manualDeposit.ts`,直接点与审批执行共用),
// 这里只剩**冲正**的(冲正不是「入账」)与「参数不合法、还没走到入口」的那一种。
const ACTIONS = ['credit', 'reverse', 'sgpayRequery'] as const;
interface RejectCtx { tenantId: string; actorLabel: string; ip?: string; orderId: string; action: (typeof ACTIONS)[number] }

async function auditDepositRejected(
  ctx: RejectCtx, reason: string,
  order: { method: string; requestedAmount: string; requestedCurrency: string; status: string } | null,
  operatorReason?: string,
) {
  await writeRejectionAudit({
    tenantId: ctx.tenantId, actorLabel: ctx.actorLabel, action: `deposit.${ctx.action}`,
    targetType: 'deposit', targetId: ctx.orderId, reason, ip: ctx.ip,
    metadata: {
      method: order?.method ?? null, amount: order?.requestedAmount ?? null, currency: order?.requestedCurrency ?? null,
      orderStatus: order?.status ?? null, reason: (operatorReason ?? '').trim(),
    },
  });
}

// Tenant backoffice actions on a deposit order. All scoped to the operator's
// tenant; the deposit service re-checks tenant ownership.
export async function POST(req: Request, { params }: { params: { id: string } }) {
  let ctx: RejectCtx | null = null;
  let orderForAudit: Parameters<typeof auditDepositRejected>[2] = null;
  let operatorReason: string | undefined;
  try {
    const { operator } = await adminScope('deposits.review', { tenantOnly: true });
    const raw: unknown = await req.json();
    const parsed = schema.safeParse(raw);
    const tenantId = operator.tenantId!;
    const ip = clientIp(req.headers) ?? undefined;
    // **把校验原因透出去**,不要一律「参数错误」—— 「冲正必须填原因」这类拒绝,
    // 运营看到「参数错误」只会以为系统坏了,而不知道自己少填了什么(合入清单第 4 条)。
    if (!parsed.success) {
      const message = parsed.error.issues[0]?.message ?? '参数错误';
      const rawAction = (raw && typeof raw === 'object' ? (raw as Record<string, unknown>).action : undefined);
      const act = ACTIONS.find((a) => a === rawAction);
      if (act) {
        await auditDepositRejected({ tenantId, actorLabel: operator.email, ip, orderId: params.id, action: act }, message, null);
      }
      return jsonError(message);
    }

    const order = await prisma.depositOrder.findUnique({ where: { id: params.id } });
    if (!order || order.tenantId !== tenantId) return jsonError('订单不存在', 404);
    ctx = { tenantId, actorLabel: operator.email, ip, orderId: order.id, action: parsed.data.action };
    orderForAudit = order;
    operatorReason = parsed.data.reason;
    // 人工入账入口的调用身份。**上限 / 原因 / 哈希 / 状态 / 审批闸 / 留痕全在入口里**,路由只管权限与解析。
    const actor = { tenantId, operatorId: operator.id, actorLabel: operator.email, ip };

    // 「向 SGPay 反查」(PRD §3.6):走入口的反查函数 —— 只许 CREATED / CONFIRMING / EXPIRED,已入账的拒绝,必留痕。
    if (parsed.data.action === 'sgpayRequery') {
      const credited = await requerySgpayDeposit(actor, { orderId: order.id });
      return jsonOk({ id: credited.id, status: credited.status, reconStatus: credited.reconStatus });
    }

    if (parsed.data.action === 'credit') {
      // 人工确认到账(线下已收到款 / 手工核对链上转账):经入口 —— 法币按运营填的实到金额(不填 = 下单金额)入账,
      // 加密必须带链上哈希;单笔上限、原因必填、状态闸、审批闸都在入口里,**已失败 / 已过期 / 已冲正的单子不再能被入账**。
      const out = await submitManualDeposit(actor, {
        kind: 'confirm', orderId: order.id, reason: parsed.data.reason ?? '',
        receivedAmount: parsed.data.receivedAmount, txHash: parsed.data.txHash,
      });
      if (out.pending) return jsonOk({ pending: true, requiredCount: out.requiredCount, approverHint: out.approverHint });
      const r = out.result;
      if (r.source !== 'fiat_confirm' && r.source !== 'crypto_confirm') return jsonError('未预期的入账结果', 500);
      return jsonOk({ id: r.orderId, status: r.status, reconStatus: r.reconStatus });
    }

    // 冲正:成功那条审计交给冲正函数在**自己的事务内**写(T17):写不进去 → 业务整体回滚;幂等短路(已冲正)不写。
    // 原因必须进审计 metadata(此前只记了方式/金额/币种,原因传进服务层就没了)。
    const result = await reverseDeposit({
      orderId: order.id, tenantId, reason: parsed.data.reason,
      audit: {
        tenantId, actorLabel: operator.email,
        action: 'deposit.reverse', targetType: 'deposit', targetId: order.id,
        metadata: { method: order.method, amount: order.requestedAmount, currency: order.requestedCurrency, reason: (parsed.data.reason ?? '').trim() },
        ip,
      },
    });
    return jsonOk({ id: result.id, status: result.status, reconStatus: result.reconStatus });
  } catch (e) {
    if (e instanceof ApprovalError) return jsonError(e.message, 409);
    if (e instanceof DepositError) {
      // 确认到账 / 反查的被拒留痕已由入口写过;这里只补**冲正**的。
      if (ctx && ctx.action === 'reverse') await auditDepositRejected(ctx, e.message, orderForAudit, operatorReason);
      return jsonError(e.message, 400);
    }
    return handleError(e);
  }
}
