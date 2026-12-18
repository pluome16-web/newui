import 'server-only';
import type { DepositOrder } from '@prisma/client';
import { prisma } from './prisma';
import { DepositError, creditFiatDeposit } from './deposits';
import { requireApproval, ApprovalError } from './approvals';
import { writePendingApprovalAudit, writeRejectionAudit } from './audit';
import { tenantById } from './tenant';
import { sgpayRuntime } from './fiatPay';
import { sgpayQueryDeposit } from './sgpay';
import { SGPAY_CHANNEL, sgpayStatusOf } from './sgpaySpec';
import { withTxRetry } from './txRetry';
import {
  ManualDepositError, checkManualDeposit, orderStatusGuard, runManualDeposit,
  auditManualDepositRefusal, type ManualRunCtx, type ManualRunResult,
} from './manualDepositRun';
import {
  SGPAY_REQUERY_STATUSES, normalizeTxHash, sourceOf, statusRefusal, type ManualDepositPayload,
} from './manualDepositSpec';

export { ManualDepositError } from './manualDepositRun';
export type { ManualRunResult } from './manualDepositRun';

/**
 * **人工入账统一入口**(战役「风控与审计整改」T11,PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.1)。
 *
 * 后台三个路由(确认到账 / 反查、结算导入、手工补记)**只许调本文件**;直接调 `creditFiatDeposit` /
 * `confirmCryptoDeposit` / `creditCryptoTransfer` 的路由会被 `test/manualDepositEntry.test.ts` 点名。
 * 五种来源各自的闸、三条承重口径见 `manualDepositRun.ts` 文件头 —— 别在这里重抄。
 *
 * 本文件负责的是**提交那一头**:整理 payload → 预检(与执行时同一份判定)→ 审批闸 → 闸关就直接执行。
 * 审批通过后由审批执行器调 `manualDepositRun.runManualDeposit`(那一头不经过本文件,避免 approvals ↔ approvalActions 循环引用)。
 * 「向 SGPay 反查」也在这里:金额来自通道、不受上限、不进审批闸,但**统一走状态闸并必须留痕**。
 */

export interface ManualActor {
  tenantId: string;
  operatorId: string;
  /** 操作员邮箱 —— 审计 / 账本里的「谁做的」。 */
  actorLabel: string;
  ip?: string;
}

// 结算导入(kind: 'settlement')已于 T5(战役「对账优化」,2026-09-25)改只读核对,摘掉入账支 ——
// 不再是这个联合类型的一支;新的只读导入走 `reconStatementImport.importSettlementStatement`,
// 路由 `src/app/api/admin/settlements/route.ts` 直调它,不再经本入口。
export type ManualDepositRequest =
  | { kind: 'confirm'; orderId: string; reason: string; receivedAmount?: string; txHash?: string }
  | { kind: 'manual'; network: string; txHash: string; toAddress: string; amount: string; logIndex?: number; reason: string };

export type ManualDepositOutcome =
  | { pending: true; approvalId: string; requiredCount: number; approverHint: string }
  | { pending: false; result: ManualRunResult };

/** 审批单的去重对象:确认到账 = 这张订单;补记 = 这个链上哈希(同一笔转账不能有两张在途,同地址的不同转账互不挡);结算导入 = 没有(按内容指纹)。 */
function targetIdOf(p: ManualDepositPayload): string | undefined {
  const src = sourceOf(p);
  if (src === 'fiat_confirm' || src === 'crypto_confirm') return (p as Extract<ManualDepositPayload, { orderId: string }>).orderId;
  if (src === 'manual') return normalizeTxHash((p as Extract<ManualDepositPayload, { network: string }>).txHash) || undefined;
  return undefined;
}

/** 「转审批」留痕的动作名与内容:`approval.submit` 那条只带指纹,金额 / 原因 / 哈希要靠这一条。 */
function pendingAuditOf(p: ManualDepositPayload): { action: string; targetType?: string; targetId?: string; metadata: Record<string, unknown> } {
  const src = sourceOf(p);
  if (src === 'fiat_confirm' || src === 'crypto_confirm') {
    const c = p as Extract<ManualDepositPayload, { orderId: string }>;
    return {
      action: 'deposit.credit', targetType: 'deposit', targetId: c.orderId,
      metadata: {
        source: src, amount: c.amount ?? null, currency: c.currency ?? null, reason: c.reason.trim(),
        ...('receivedAmount' in c && c.receivedAmount ? { receivedAmount: c.receivedAmount } : {}),
        ...('txHash' in c ? { txHash: c.txHash } : {}),
      },
    };
  }
  if (src === 'settlement_import') {
    const s = p as Extract<ManualDepositPayload, { lines: unknown }>;
    return { action: 'settlement.import', metadata: { source: src, channel: s.channel, fileSource: s.fileSource, total: s.lines.length, reason: s.reason.trim() } };
  }
  const m = p as Extract<ManualDepositPayload, { network: string }>;
  return {
    action: 'deposit.manualCredit',
    metadata: { source: 'manual', network: m.network, txHash: m.txHash, toAddress: m.toAddress, amount: m.amount, logIndex: m.logIndex, reason: m.reason.trim() },
  };
}

/** 请求 → 审批单 payload。确认到账:来源由**订单自己的类型**决定(不信请求),并把玩家名 / 金额快照给审批人看。 */
async function buildPayload(actor: ManualActor, req: ManualDepositRequest): Promise<ManualDepositPayload> {
  if (req.kind === 'manual') {
    return {
      source: 'manual', network: req.network, txHash: normalizeTxHash(req.txHash) || (req.txHash ?? ''),
      toAddress: req.toAddress, amount: req.amount, logIndex: req.logIndex ?? 0, reason: req.reason ?? '',
    };
  }
  const order = await prisma.depositOrder.findFirst({ where: { id: req.orderId, tenantId: actor.tenantId } });
  if (!order) throw new ManualDepositError('充值订单不存在');
  const user = await prisma.user.findFirst({ where: { id: order.userId, tenantId: actor.tenantId }, select: { username: true } });
  const snapshot = { orderId: order.id, reason: req.reason ?? '', username: user?.username, amount: order.requestedAmount, currency: order.requestedCurrency };
  if (order.method === 'CRYPTO') {
    return { source: 'crypto_confirm', ...snapshot, txHash: normalizeTxHash(req.txHash) };
  }
  const receivedAmount = (req.receivedAmount ?? '').trim();
  return { source: 'fiat_confirm', ...snapshot, ...(receivedAmount ? { receivedAmount } : {}) };
}

/**
 * 提交一笔人工入账(确认到账 / 结算导入 / 手工补记)。
 *
 * 顺序:整理 payload → **预检**(上限 · 原因 · 哈希 · 状态 · 哈希已用过;被拒写 `.rejected`)→ 审批闸
 * (开着 = 建审批单、**一分不入**,写 `.pending_approval` 留痕并告诉运营等谁批;关着 = 返回 null)→ 直接执行。
 * 执行时**再过一遍同一份判定**,上限读那一刻的配置,哈希与状态在入账事务的锁内再判(见 `manualDepositRun.ts`)。
 */
export async function submitManualDeposit(actor: ManualActor, req: ManualDepositRequest): Promise<ManualDepositOutcome> {
  const ctx: ManualRunCtx = { tenantId: actor.tenantId, actorLabel: actor.actorLabel, ip: actor.ip };
  const payload = await buildPayload(actor, req);
  await checkManualDeposit(ctx, payload);

  let pending: Awaited<ReturnType<typeof requireApproval>>;
  try {
    pending = await requireApproval({
      tenantId: actor.tenantId,
      actionKey: 'deposit.manualCredit',
      targetId: targetIdOf(payload),
      operatorId: actor.operatorId,
      operatorLabel: actor.actorLabel,
      // payload **提交时固化**:挂起期间有人改了金额就不是同一件事了。上限是例外 —— 它在执行那一刻重读。
      payload,
    });
  } catch (e) {
    // 提交审批被拒(如「该操作已在审批中」)也留痕;原样再抛,拒绝本身不变。
    if (e instanceof ApprovalError) await auditManualDepositRefusal(ctx, payload, e.message);
    throw e;
  }
  if (pending) {
    const a = pendingAuditOf(payload);
    await writePendingApprovalAudit({
      tenantId: actor.tenantId, actorLabel: actor.actorLabel, action: a.action,
      targetType: a.targetType, targetId: a.targetId, ip: actor.ip,
      approvalId: pending.id, requiredCount: pending.requiredCount, metadata: a.metadata,
    });
    return { pending: true, approvalId: pending.id, requiredCount: pending.requiredCount, approverHint: pending.approverHint };
  }
  return { pending: false, result: await runManualDeposit(ctx, payload) };
}

// ══ 向 SGPay 反查 ═════════════════════════════════════════════════════════════
/**
 * 「向 SGPay 反查」:EXPIRED + 回调重发耗尽的已付款单,零自动路径的残余窗口 —— 反查到 succeeded 就走**同一个**入账函数
 * (幂等锚照常),让玩家侧「已付款到账后会自动入账」的承诺在全时段为真。
 *
 * 与四种人工来源的区别(PRD §3.1 表):金额取**通道返回的实到金额**(不是人填的),所以**不受上限、不进审批闸、不落
 * `manual_credit` 标记、不要求原因**;但同样**只许 CREATED / CONFIRMING / EXPIRED**(已入账 / 已失败 / 已冲正一律拒绝),
 * 并且**必须留痕** —— 成功一条 `deposit.sgpayRequery`(与入账同事务),被拒一条 `.rejected`。
 */
export async function requerySgpayDeposit(actor: ManualActor, args: { orderId: string }): Promise<DepositOrder> {
  const { tenantId } = actor;
  const order = await prisma.depositOrder.findFirst({ where: { id: args.orderId, tenantId } });
  if (!order) throw new ManualDepositError('充值订单不存在');

  const refuse = async (message: string): Promise<never> => {
    await writeRejectionAudit({
      tenantId, actorLabel: actor.actorLabel, action: 'deposit.sgpayRequery',
      targetType: 'deposit', targetId: order.id, reason: message, ip: actor.ip,
      metadata: {
        method: order.method, amount: order.requestedAmount, currency: order.requestedCurrency,
        orderStatus: order.status, reason: '',
      },
    });
    throw new ManualDepositError(message);
  };

  if (order.channel !== SGPAY_CHANNEL) return refuse('只有 SGPay 订单支持反查');
  const statusRefused = statusRefusal(order.status, SGPAY_REQUERY_STATUSES);
  if (statusRefused) return refuse(statusRefused);
  const tenant = await tenantById(tenantId);
  const rt = tenant ? sgpayRuntime(tenant) : null;
  if (!rt) return refuse('SGPay 未启用或配置异常');
  const res = await sgpayQueryDeposit(rt, order.id);
  if (res.code === 10117) return refuse('SGPay 侧无此单(下单当时未送达)—— 玩家没有可入账的付款');
  if (res.code !== 200 || !res.data) return refuse(`SGPay 查询失败(${res.code} ${res.message})`);
  const st = sgpayStatusOf(res.data.status);
  if (st !== 'succeeded') return refuse(`SGPay 侧状态为 ${st ?? '未知'},未付款成功,不能入账`);

  const snapshot: Record<string, unknown> = { ...res.data };
  delete snapshot.sign;
  const actual = res.data.actual_amount !== undefined && res.data.actual_amount !== null && String(res.data.actual_amount).trim() !== ''
    ? String(res.data.actual_amount).trim() : undefined;
  try {
    return await withTxRetry(() => creditFiatDeposit({
      // `via: 'requery'`(FP-15):这是**运营点出来的**入账,不是 SGPay 的回调。
      // 传 'webhook' 的话,账本 metadata 里它和一笔真回调长得一模一样,事后查「这笔为什么进来了」会指向一个根本没发生过的回调。
      orderId: order.id, tenantId, via: 'requery',
      payerRef: res.data!.no ? String(res.data!.no) : undefined,
      receivedAmount: actual, receivedCurrency: 'CNY',
      gatewayMeta: { fee: res.data!.fee !== undefined ? String(res.data!.fee) : undefined, providerNo: res.data!.no ? String(res.data!.no) : undefined, snapshot },
      // 审计**与入账同一个事务**(T17):写不进去 → 入账整体回滚。
      audit: {
        tenantId, actorLabel: actor.actorLabel,
        action: 'deposit.sgpayRequery', targetType: 'deposit', targetId: order.id,
        metadata: { amount: order.requestedAmount, actual: actual ?? null },
        ip: actor.ip,
      },
      // 状态闸在入账事务内(订单行锁之后)再判一次:已入账的单子**拒绝**,不再当成幂等成功静默返回(与四种人工来源同一口径)。
      guard: orderStatusGuard(order.id, SGPAY_REQUERY_STATUSES),
    }));
  } catch (e) {
    // 入账函数 / 状态闸抛的业务拒绝(如并发下已被回调入账、通道实付金额缺失)也留痕。
    if (e instanceof DepositError) await refuse(e.message);
    throw e;
  }
}
