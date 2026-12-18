import { confirmCryptoDeposit, creditFiatDeposit, DepositError } from '@/lib/deposits';
import { secretEquals } from '@/lib/centralAuth';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { handleSgpayCallback } from '@/lib/sgpayCallback';
import { SGPAY_CHANNEL } from '@/lib/sgpaySpec';
import { prisma } from '@/lib/prisma';
import { mockFiatEnabled } from '@/lib/mockFiat';

// Payment channel callback — the integration seam. A real crypto watcher / fiat
// gateway POSTs settlement events here; the built-in mock E2E posts the same
// shape with the shared secret. Idempotent (the deposit service de-dupes on the
// order's credited state). Swapping to a real channel = point its webhook here.
//
//   crypto_confirmed: { orderId, txHash, amount?, confirmations? }  -> credit on confirmation
//   fiat_received:    { orderId, payerRef? }                        -> credit on funds arrival
// Fiat uses the SAME confirm-then-credit model as crypto: we credit only after
// the funds-arrival message, never before.
//
// ── 两条分支**代码级互斥**(PRD §3.4 / v3 审查 E#7):────────────────────────
// `channel=sgpay` 走 SGPay 验签(租户签名密钥),其余 channel 走共享密钥。
// mock 分支必须断言目标订单**不是** sgpay 单 —— 否则持 PAYMENT_WEBHOOK_SECRET 就能
// 给 sgpay 订单按任意金额入账,绕过验签与「按锁定牌价换算」两道闸。
export async function POST(req: Request, { params }: { params: { channel: string } }) {
  try {
    if (params.channel === SGPAY_CHANNEL) {
      // sgpay 分支:验签/应答/入账全在 handleSgpayCallback(应答成功 = 纯文本 `ok`,
      // 不是 JSON —— SGPay 只认它;别在这条分支上顺手统一成 jsonOk)。
      return await handleSgpayCallback(req);
    }

    // 模拟回调的生产闸(T18):关着时一律 404,且**在验签之前** —— 带对密钥、带错密钥、没带密钥
    // 都是同一个 404,不比较密钥、不读库,也就不泄露开关状态(错密钥若回 401,等于告诉外面
    // 「这里有一个验签的口子」)。放在 sgpay 分支之后:SGPay 回调两态都照常。
    if (!mockFiatEnabled()) return new Response(null, { status: 404 });

    // Fail CLOSED: verify against PAYMENT_WEBHOOK_SECRET with a constant-time compare
    // and NO source-code fallback. The webhook credits balance from the amounts it
    // reports, so it must be a trusted, authenticated gateway — a public default
    // secret here is a forge-any-deposit skeleton key (DEP-2/DEP-4).
    if (!secretEquals(req.headers.get('x-webhook-secret'), process.env.PAYMENT_WEBHOOK_SECRET)) {
      return jsonError('回调签名校验失败', 401);
    }

    const body = (await req.json().catch(() => ({}))) as {
      event?: string; orderId?: string; txHash?: string; amount?: string; confirmations?: number; payerRef?: string; currency?: string;
    };
    if (!body.orderId || !body.event) return jsonError('缺少参数', 400);

    // 互斥断言(另一半):mock 秘钥动不了 sgpay 单。
    const target = await prisma.depositOrder.findUnique({ where: { id: body.orderId }, select: { channel: true } });
    if (target?.channel === SGPAY_CHANNEL) {
      return jsonError('sgpay 订单只接受 SGPay 验签回调', 403);
    }

    if (body.event === 'crypto_confirmed') {
      const order = await confirmCryptoDeposit({
        orderId: body.orderId,
        txHash: body.txHash || `mocktx_${body.orderId}`,
        amount: body.amount,
        confirmations: body.confirmations,
      });
      return jsonOk({ orderId: order.id, status: order.status, reconStatus: order.reconStatus });
    }

    if (body.event === 'fiat_received') {
      // Bind the credit to the gateway-confirmed arrival amount, not the user's
      // requested amount (DEP-1). Falls back to requested only if the gateway omits it.
      const order = await creditFiatDeposit({
        orderId: body.orderId, payerRef: body.payerRef, via: 'webhook',
        receivedAmount: body.amount, receivedCurrency: body.currency,
      });
      return jsonOk({ orderId: order.id, status: order.status, reconStatus: order.reconStatus });
    }

    return jsonError('未知事件类型', 400);
  } catch (e) {
    if (e instanceof DepositError) return jsonError(e.message, 400);
    return handleError(e);
  }
}
