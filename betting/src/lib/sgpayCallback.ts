import 'server-only';
// SGPay 异步回调处理(PRD §3.4)。路由 `/api/integrations/payments/sgpay` 委托到这里。
//
// 应答口径(Q8 方向):受理成功 = **纯文本 `ok`**(SGPay 只认它);任何拒绝/失败
// 返回 JSON 错误(≠ok)→ SGPay 按「共 5 次、每 5 秒」重发 —— 我方密钥配错时这就是
// 修复窗口,伪造时重发无害。HTTP 状态码文档未说,按 200/4xx 实现,联调复核(§11)。

import { prisma } from './prisma';
import { jsonError } from './api';
import { tenantById } from './tenant';
import { writeAudit } from './audit';
import { clientIp } from './clientIp';
import { ipRateLimit } from './rateLimit';
import { withTxRetry } from './txRetry';
import { sendToTenantOperators } from './notifications';
import { sgpayVerify } from './sgpaySign';
import { SGPAY_CHANNEL, normalizeMid, sgpayStatusOf } from './sgpaySpec';
import { sgpayRuntime, type SgpayRuntime } from './fiatPay';
import { creditFiatDeposit, DepositError } from './deposits';
import { markFiatCreditRejected } from './fiatAlerts';

function okText(): Response {
  return new Response('ok', { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } });
}

/**
 * 拒绝路径的限流(防验签时序探测 + 审计告警刷屏;成功路径不限)。
 *
 * **四条拒绝分支都要先过它,再写审计**(FP-08,2026-09-04)。原来只有三条过、
 * 而且过的位置在 `writeAudit` **之后** —— 于是「限流」只换了应答码,审计行照写不误:
 * 商户号那条分支排在验签之前、**不需要任何签名**就能到达(知道任一有效订单号即可),
 * 无限次触发 = 无限行 `AuditLog`。位置提前之后,单 IP 的审计写入被 30 次/10 分钟封顶,
 * 而联调期真实的配置错(SGPay 共重发 5 次)远在阈值以下,一条都不会丢。
 */
async function overBadLimit(req: Request): Promise<boolean> {
  const rl = await ipRateLimit(req, 'sgpaycb-bad', 30, 10 * 60 * 1000);
  return !rl.ok;
}

// 验签失败/IP 拒的阈值告警(§3.4·3):同租户 10 分钟 ≥3 次 → 站内告警租户管理员。
// 进程内滑动窗口(单实例部署;多实例下各实例独立计数,告警只会更敏感,不会漏)。
// **不挂 RiskFlag** —— 它以玩家为主体,订单玩家没做错任何事。
const badWindow = new Map<string, number[]>();
const alertedAt = new Map<string, number>();
async function countBadAndAlert(tenantId: string, kind: string): Promise<void> {
  const now = Date.now();
  const arr = (badWindow.get(tenantId) ?? []).filter((t) => now - t < 10 * 60 * 1000);
  arr.push(now);
  badWindow.set(tenantId, arr);
  if (arr.length >= 3 && now - (alertedAt.get(tenantId) ?? 0) > 10 * 60 * 1000) {
    alertedAt.set(tenantId, now);
    await sendToTenantOperators({
      tenantId, senderLabel: '法币支付',
      title: 'SGPay 回调异常告警',
      body: `10 分钟内已有 ${arr.length} 次回调被拒(${kind})。若正在联调,多为签名密钥/IP 白名单配置不一致;若无人操作,可能有人在伪造回调,请检查配置并留意订单。`,
    }).catch(() => {});
  }
}

function s(v: unknown): string | undefined {
  if (v === null || v === undefined) return undefined;
  const t = String(v).trim();
  return t ? t : undefined;
}

export async function handleSgpayCallback(req: Request): Promise<Response> {
  const body = (await req.json().catch(() => null)) as { data?: Record<string, unknown> } | null;
  const data = body?.data;
  const orderNo = data ? s(data.order_no) : undefined;
  if (!data || !orderNo) {
    if (await overBadLimit(req)) return jsonError('请求过于频繁', 429);
    return jsonError('报文缺失 data.order_no', 400);
  }

  // 租户来源 = 订单行(order_no 是我方 DepositOrder.id),**绝不信 payload 自称的 mid**;
  // mid 只用于与租户配置比对(下面)。解析不到订单 = 定位不到租户,验签密钥都拿不到 ——
  // 仅日志级接受(PRD §3.4·1 明写),计入限流。
  const order = await prisma.depositOrder.findUnique({ where: { id: orderNo } });
  if (!order || order.channel !== SGPAY_CHANNEL) {
    if (await overBadLimit(req)) return jsonError('请求过于频繁', 429);
    // FP-14(2026-09-05):这一支有**两种**成因,排查方向完全相反 ——
    //   ① 单号在库里根本没有:多半是订单号传错/我方还没落库;
    //   ② 单号在,但那是别的通道的单(mock 法币、加密充值):是**通道打串**,
    //      单号一点没丢。E2E 的「互斥②」跑的正是这一支。
    // 原来两种都写「回调指向不存在的订单」,联调时会照着「单号丢了」查一圈空。
    // ⚠️ **对外应答两种一致**(都回「订单不存在」):这个端点无认证,应答分岔就是
    // 一个订单号存在性探测口。分岔只在服务端日志里。
    console.warn(order
      ? `[sgpay-cb] 回调指向的订单存在,但不是 sgpay 单(channel=${order.channel})—— 通道打串,不是单号丢了`
      : '[sgpay-cb] 回调指向不存在的订单(仅记日志,PRD §3.4·1 接受项)');
    return jsonError('订单不存在', 400);
  }

  const tenant = await tenantById(order.tenantId);
  let rt: SgpayRuntime | null = null;
  try {
    rt = tenant ? sgpayRuntime(tenant) : null;
  } catch {
    // 密文解不开 = 配置损坏,不是「没配」—— 要能被看见。
    // 限流排在 writeAudit **之前**,与其余三条拒绝分支一致(验收 R-1:
    // 本支原来漏了,HTTP 实测 40 发全部写进审计、一次 429 都没有 —— 正是 FP-08 要堵的审计灌水)。
    if (await overBadLimit(req)) return jsonError('请求过于频繁', 429);
    await writeAudit({ tenantId: order.tenantId, actorLabel: 'sgpay', action: 'sgpay.callback.configBroken', targetType: 'depositOrder', targetId: order.id });
  }
  if (!rt) return jsonError('通道未启用或配置异常', 400);

  // IP 白名单(Q4:空 = 不校验)。语义与游戏方回调白名单一致 —— 挡误连的减噪层,
  // 主闸是验签,所以 trustForwarded 无条件开(clientIp 头注写明的那两种语义之二)。
  if (rt.callbackIps.length > 0) {
    const ip = clientIp(req.headers, { trustForwarded: true });
    if (!ip || !rt.callbackIps.includes(ip)) {
      if (await overBadLimit(req)) return jsonError('请求过于频繁', 429);
      await writeAudit({ tenantId: order.tenantId, actorLabel: 'sgpay', action: 'sgpay.callback.ipRejected', targetType: 'depositOrder', targetId: order.id, metadata: { ip: ip ?? '(取不到)' } });
      await countBadAndAlert(order.tenantId, 'IP 不在白名单');
      return jsonError('来源不允许', 403);
    }
  }

  // mid 比对:双方 String() 归一(文档 Number/字符串混用,严格比对会拒掉全部真回调)。
  if (normalizeMid(data.mid) !== normalizeMid(rt.mid)) {
    if (await overBadLimit(req)) return jsonError('请求过于频繁', 429);
    await writeAudit({ tenantId: order.tenantId, actorLabel: 'sgpay', action: 'sgpay.callback.midMismatch', targetType: 'depositOrder', targetId: order.id });
    await countBadAndAlert(order.tenantId, '商户号不匹配');
    return jsonError('商户不匹配', 400);
  }

  // 验签(必选;常数时间比较在 sgpayVerify 里)。只签 data 内字段(README §6)。
  if (!sgpayVerify(data, rt.signKey)) {
    if (await overBadLimit(req)) return jsonError('请求过于频繁', 429);
    await writeAudit({ tenantId: order.tenantId, actorLabel: 'sgpay', action: 'sgpay.callback.badSign', targetType: 'depositOrder', targetId: order.id });
    await countBadAndAlert(order.tenantId, '验签失败');
    return jsonError('签名校验失败', 400); // Q8:非 ok → SGPay 重发
  }

  // ⚠️ 判定**只读 data 内(签名覆盖)字段**;顶层 code/message/utr 不在签名集合里,
  // 可被持样本者任意改写 —— 仅存快照,不参与任何分支(PRD §3.4·4)。
  const status = sgpayStatusOf(data.status);
  if (status === 'succeeded') {
    const snapshot: Record<string, unknown> = { ...data };
    delete snapshot.sign; // 验完即无用,不进快照(PRD §3.4·8)
    try {
      await withTxRetry(() => creditFiatDeposit({
        orderId: order.id,
        tenantId: order.tenantId,
        via: 'webhook',
        payerRef: s(data.no),
        // 缺 actual_amount → creditFiatDeposit 的 sgpay 分支拒绝入账(fail-closed),
        // 这里不做 requestedAmount 兜底 —— 那正是要封死的隐式回退。
        receivedAmount: s(data.actual_amount),
        receivedCurrency: 'CNY',
        // 付款人:回调文档键名 `payer_name`,查询接口实测是 `pay_name`(联调 P8)——
        // 两个都认,防 SGPay 哪天在回调里也换成另一个;只进订单留痕,不进日志/玩家接口。
        gatewayMeta: { fee: s(data.fee), payerName: s(data.payer_name) ?? s(data.pay_name), providerNo: s(data.no), snapshot },
      }));
    } catch (e) {
      if (e instanceof DepositError) {
        // 审计 + **站内告警运营** + 在订单上写 creditBlocked(FP-02):玩家真付了钱,
        // 我方正确地拒绝入账,但此前没有任何东西叫人 —— 25 秒后 SGPay 放弃重发、
        // 2 小时后单子被标 EXPIRED 并退出兜底轮询扫描面,信号永久归零,钱留在 SGPay。
        await markFiatCreditRejected({ tenantId: order.tenantId, orderId: order.id, reason: e.message, via: 'webhook' });
        return jsonError(e.message, 400); // 非 ok → 重发;修复窗口
      }
      throw e;
    }
    return okText();
  }
  if (status === 'failed') {
    // 条件更新:并发下**绝不**把 CREDITED 覆盖成 FAILED(钱入了、单面显示失败 = 对账错乱)。
    await prisma.depositOrder.updateMany({ where: { id: order.id, status: 'CREATED' }, data: { status: 'FAILED' } });
    return okText();
  }
  if (status === 'inprogress') return okText(); // 等终态;终态是否另发通知未知,轮询兜底(§3.4·5)
  return jsonError('未知订单状态', 400);
}
