import { z } from 'zod';
import { requireUser } from '@/lib/auth';
import { createDepositOrder, createSgpayOrder, retrySgpayOrder, DepositError } from '@/lib/deposits';
import { issueCryptoDepositAddress } from '@/lib/depositAddressIssue';
import { sgpayPlayerChannels } from '@/lib/fiatPay';
import { sanitizePayForm } from '@/lib/sgpaySpec';
import { clientIp } from '@/lib/clientIp';
import { resolveTenant } from '@/lib/tenant';
import { FIAT_DEPOSIT_CURRENCIES } from '@/lib/money';
import { ALL_NETWORKS, networkConfig } from '@/lib/networks';
import { liveNetworks, tenantMinDepositUsd } from '@/lib/custody';
import { tenantVisibleTokens } from '@/lib/custody';
import { tenantById } from '@/lib/tenant';
import { AnalyticsEvents } from '@/lib/analyticsEvents';
import { prisma } from '@/lib/prisma';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { ipRateLimit } from '@/lib/rateLimit';
import { currentVisitId } from '@/lib/visit';
import type { DepositNetwork } from '@prisma/client';
import { assertNotDemoAccount } from '@/lib/demoAccountGuard';
import { DEMO_ACCOUNT_DEPOSIT_MESSAGE } from '@/lib/demoModeConfig';

// GET: the crypto networks this tenant has live (self-custody) + fiat currencies,
// so the deposit modal can offer a chain picker.
export async function GET() {
  try {
    const user = await requireUser();
    const tenant = await tenantById(user.tenantId);
    if (!tenant) return jsonError('租户不存在', 404);
    const networks = liveNetworks(tenant).map((n) => {
      const c = networkConfig(n);
      // **这条链收得了哪些币**(2026-09-01 盘点 F7)。玩家页据此告诉他「可以转哪几种」——
      // 改之前每条链只报一个币,而玩家转了别的币会静默消失(F1 那个形态)。
      // 地址是**同一个**(EVM 一家族一地址),所以这里不需要按币分地址。
      // 列表只用来画链的选项,币种在这里只是**一行显示文本**;真正供核对的
      // 「币种 + 合约地址」在取地址那一次返回(下面)。同名字段两种形状最容易被下一个人
      // 拿错,所以这里干脆不带 `tokens`。
      return { network: n, label: c.label,
        token: tenantVisibleTokens(tenant, n).join(' / '),
        confirmations: c.confirmations, isTestnet: c.isTestnet };
    });
    // SGPay 通道(PRD §3.7·1):未启用 → 空数组,玩家端法币段整个不出现(不出现 ≠ 报错)。
    return jsonOk({ networks, fiat: FIAT_DEPOSIT_CURRENCIES, minUsd: tenantMinDepositUsd(tenant), sgpayChannels: sgpayPlayerChannels(tenant) });
  } catch (e) {
    return handleError(e);
  }
}

const schema = z.object({
  network: z.string().optional(), // crypto: pick a chain → returns a deposit address
  currency: z.string().optional(), // fiat: currency + amount → creates an order
  amount: z.string().optional(),
  gateway: z.string().max(64).optional(), // sgpay: 通道编码 → 建单并下单
  retryOrderId: z.string().max(64).optional(), // sgpay:「支付信息获取失败」态的重试(同 order_no 不换号)
  from: z.unknown(), // sgpay: 在哪一版页面下的单,只用来选跳回哪一页(`depositReturnPath`);乱值按旧站,不报错
});

export async function POST(req: Request) {
  try {
    const rl = await ipRateLimit(req, `dep`, 20, 10 * 60 * 1000);
    if (!rl.ok) return jsonError('创建订单过于频繁,请稍后再试', 429);
    const user = await requireUser();
    // 演示账号是共享的:开着演示模式的站点上任何访客都能一键登录进来(PRD 2026-09-23-mobile-demo-panel §3.3)。
    await assertNotDemoAccount(user, DEMO_ACCOUNT_DEPOSIT_MESSAGE);
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const { network, currency, amount, gateway, retryOrderId, from } = parsed.data;

    // Crypto: address-driven. Return the player's fixed address for the chain.
    if (network) {
      if (!ALL_NETWORKS.includes(network as DepositNetwork)) return jsonError('不支持的网络');
      // 取地址走 `issueCryptoDepositAddress`:地址由冷变热时它会顺带对这个地址回溯补查一次
      // (PRD 2026-09-13 deposit-scan-idle-cursor-and-lag §3.1b)。**不等补查结果** —— 在 Arbitrum 上
      // 要翻几十页日志,玩家不该为此等地址;失败吞掉,玩家仍有「已转账但没到账?」按钮。
      const { address, autoRescan } = await issueCryptoDepositAddress({ tenantId: user.tenantId, userId: user.id, network: network as DepositNetwork });
      void autoRescan?.catch(() => {});
      // 充值发起(加密):玩家选定链并取走收款地址,就是一次发起意图。
      // post-commit + 吞异常 —— 埋点绝不能挡住玩家拿地址。
      AnalyticsEvents.depositInitiated(prisma, {
        tenantId: user.tenantId, userId: user.id, method: 'CRYPTO', network, currency: null, visitId: currentVisitId(),
      }).catch(() => {});
      const c = networkConfig(network as DepositNetwork);
      const tenant = await tenantById(user.tenantId);
      const shown = tenant ? tenantVisibleTokens(tenant, network as DepositNetwork) : c.tokens.map((t) => t.symbol);
      const visible = c.tokens.filter((t) => shown.includes(t.symbol));
      return jsonOk({
        method: 'CRYPTO', network, label: c.label,
        // 同上:报**全部**可收的币,不是只报第一个。
        //
        // 带上合约地址(2026-09-02):充值页让玩家先选币再核对合约 —— 币种名在
        // 各交易所并不统一(同一个代币可能显示成别的 ticker),**合约地址才是唯一标识**。
        // 只给 symbol 的话「核对」这一步就只能靠名字,而名字恰恰是最容易对错的东西。
        // 不带 decimals:前端不做任何金额换算,给了只会诱导有人在前端算钱。
        // 只展示租户勾选的那几个(2026-09-02 丙)。**扫链不受影响** ——
        // 玩家仍然可能转没勾选的币过来(地址是同一个),收到照样入账。
        // 这个开关只减少「我们推荐你转什么」,不减少「我们认什么」。
        tokens: visible.map((t) => ({ symbol: t.symbol, contract: t.contract })),
        token: visible.map((t) => t.symbol).join(' / '),
        // ── **我们实际认哪几个币**(2026-09-02 第二轮盘点 #3)────────────────────
        // 上面那个 `tokens` 是「推荐你转什么」(租户勾的 ∩ 平台开着的)。
        // 而扫链入账走的是 `networkConfig().tokens` **全量** —— 没勾的、平台关了充值的,
        // 转过来照样入账。玩家页那句「转成这几种以外的币,这笔钱不会到账、
        // 系统里不会留下任何记录」用的一直是**推荐清单**,于是那句话是**假的**。
        //
        // 它在代码里被标成「F1 唯一的防线」。防线在一个方向上说假话,另一个方向
        // (真会丢钱的那个)也就没人信了。所以把两份清单在接口层就分开:
        // 推荐用 `tokens`,**边界用这个**。前端拿不到"用错那份"的机会。
        creditedTokens: c.tokens.map((t) => t.symbol),
        confirmations: c.confirmations, minUsd: tenant ? tenantMinDepositUsd(tenant) : Number(process.env.DEPOSIT_MIN_USD ?? '1'), address,
      });
    }

    // ── SGPay 真实法币通道(PRD §3.2)────────────────────────────────────────
    // Host 归属闸:notify_url/return_url 按本次请求 Host 拼(absoluteUrl),所以这个
    // Host 必须先证明属于本租户 —— 玩家伪造 Host 头会把带真实签名的回调引到他自己的
    // 服务器(v3 审查 E#7)。用 resolveTenant(与全站同一个按 Host 解析器)反解比对。
    if (gateway || retryOrderId) {
      const hostTenant = await resolveTenant();
      if (!hostTenant || hostTenant.id !== user.tenantId) return jsonError('访问域名与账号不匹配');
      const host = req.headers.get('host');
      const ip = clientIp(req.headers);
      const result = retryOrderId
        ? await retrySgpayOrder({ tenantId: user.tenantId, userId: user.id, orderId: retryOrderId, ip, host: host ?? '' })
        : await createSgpayOrder({ tenantId: user.tenantId, userId: user.id, gateway: gateway!, amountCny: amount ?? '', ip, host: host ?? '', from });
      if (!retryOrderId) {
        AnalyticsEvents.depositInitiated(prisma, {
          tenantId: user.tenantId, userId: user.id, method: 'FIAT', network: null, currency: 'CNY', visitId: currentVisitId(),
        }).catch(() => {});
      }
      const m = (result.order.metadata as Record<string, unknown> | null) ?? {};
      return jsonOk({
        method: 'FIAT', channel: 'sgpay', orderId: result.order.id, status: result.order.status,
        requestedCurrency: result.order.requestedCurrency, requestedAmount: result.order.requestedAmount,
        lockedRate: m.lockedRate ?? null, expiresAt: result.order.expiresAt,
        // 协议白名单在下发前执行(§3.7·4):非 https 的 url/qrCodeUrl 一律剥掉
        payForm: result.payForm ? sanitizePayForm(result.payForm) : null,
        pendingForm: !result.payForm, // 无表单 = 「支付信息获取失败/占位」态,前端按下面 retryable 细分
        // 无表单的两种子态区分(PRD §3.7·3):下单 HTTP 超时留了 lastSubmitError → **可重试**
        // (同 order_no 重下);10105 表单丢失只置 pendingForm、清了 lastSubmitError → 不可重试
        //(同号重提只会再撞 10105,给重试按钮就是死循环)。信号已在 metadata 里,这里只透出布尔。
        retryable: !result.payForm && m.lastSubmitError != null,
      });
    }

    // Fiat: create a pay-instructions order.
    // 这是**模拟法币通道**的建单入口(不带 gateway;SGPay 在上面 `gateway || retryOrderId` 那一支)。
    // 模拟通道默认关(T18):关着时 `createDepositOrder` 抛 `DepositError`,由下面的 catch 回 400 与「联系在线客服」文案,
    // 且发生在提单埋点之前(被拒的不算「充值发起」)。判定只在 `lib/mockFiat.ts` 一处,这里不再判一遍。
    if (currency && amount) {
      if (!FIAT_DEPOSIT_CURRENCIES.includes(currency)) return jsonError('不支持的充值币种');
      const { order } = await createDepositOrder({ tenantId: user.tenantId, userId: user.id, currency, amount });
      // 充值发起(法币):提单成功之后才记 —— 参数校验被拒的不算发起。
      AnalyticsEvents.depositInitiated(prisma, {
        tenantId: user.tenantId, userId: user.id, method: 'FIAT', network: null, currency, visitId: currentVisitId(),
      }).catch(() => {});
      return jsonOk({
        method: 'FIAT', orderId: order.id, status: order.status,
        requestedCurrency: order.requestedCurrency, requestedAmount: order.requestedAmount,
      });
    }

    return jsonError('参数错误');
  } catch (e) {
    if (e instanceof DepositError) return jsonError(e.message, 400);
    return handleError(e);
  }
}
