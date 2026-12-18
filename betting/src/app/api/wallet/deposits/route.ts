import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { fromMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { jsonOk, handleError } from '@/lib/api';
import { SGPAY_CHANNEL, sanitizePayForm, recordedArrival, type SgpayPayForm } from '@/lib/sgpaySpec';

// The player's own deposit orders (status polling + history). Scoped to the
// authenticated user, so tenant + user isolated.
export async function GET(req: Request) {
  try {
    const user = await requireUser();
    const limit = Math.min(Math.max(Number(new URL(req.url).searchParams.get('limit')) || 20, 1), 50);
    const orders = await prisma.depositOrder.findMany({
      where: { tenantId: user.tenantId, userId: user.id },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    return jsonOk({
      orders: orders.map((o) => ({
        id: o.id,
        method: o.method,
        status: o.status,
        // sgpay 单:订单视图重建要用的白名单字段(PRD §3.7·4)。**只给这几样** ——
        // metadata 里还存着回调 payload 快照(含付款人姓名)与内部参数,整包透给玩家是泄漏;
        // url/qrCodeUrl 经协议白名单清洗(非 https 剥掉)。
        ...(o.channel === SGPAY_CHANNEL ? (() => {
          const m = (o.metadata as Record<string, unknown> | null) ?? {};
          return {
            channel: SGPAY_CHANNEL,
            // 与建单响应同口径:那边给 `orderId`,列表基础字段却叫 `id` —— 组件从两处
            // 消费同一个订单形状,不补这个别名的话 rehydrate 读 order.orderId 会 undefined。
            orderId: o.id,
            gateway: typeof m.gateway === 'string' ? m.gateway : null,
            lockedRate: typeof m.lockedRate === 'string' ? m.lockedRate : null,
            expiresAt: o.expiresAt,
            payForm: m.payForm ? sanitizePayForm(m.payForm as SgpayPayForm) : null,
            pendingForm: !m.payForm,
            // 无表单子态区分(同建单响应):下单超时留了 lastSubmitError → 可重试;
            // 10105 表单丢失清了它、只置 pendingForm → 不可重试(重试必再撞 10105)。
            retryable: !m.payForm && m.lastSubmitError != null,
            // 实付额(FP-01):到账页要显示**玩家真的付了多少**,不是他下单时填的数。
            // 只给这一个标量 —— `sgpayCredit` 整包里还有付款人姓名与回调快照,不能透给玩家。
            paidAmount: recordedArrival(m)?.receivedAmount ?? null,
            // 入账被 fail-closed 拒掉过(FP-02):玩家页据此把「到账后会自动入账」
            // 换成「需人工处理」—— 对这张单前者是假话,没有任何自动路径会再碰它。
            creditBlocked: m.creditBlocked != null,
          };
        })() : {}),
        reconStatus: o.reconStatus,
        requestedCurrency: o.requestedCurrency,
        requestedAmount: o.requestedAmount,
        usdCredited: o.creditedUsdCents > 0n ? fromMinorUnits(o.creditedUsdCents, ACCOUNT_CURRENCY) : null,
        address: o.address,
        txHash: o.txHash,
        createdAt: o.createdAt,
        creditedAt: o.creditedAt,
        settledAt: o.settledAt,
      })),
    });
  } catch (e) {
    return handleError(e);
  }
}
