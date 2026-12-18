import 'server-only';
import type { DepositNetwork, DepositOrder, Prisma } from '@prisma/client';
import { prisma } from './prisma';
import {
  DepositError, creditCryptoTransfer, creditFiatDeposit, confirmCryptoDeposit, type DepositCreditGuard,
} from './deposits';
import { manualCreditLimits, overManualCreditLimit, manualCreditBaseUnits, ManualCreditError } from './manualCredit';
import {
  MANUAL_CONFIRM_STATUSES, MIN_TX_HASH_LEN, cryptoOrderUsd, fiatCreditUsd, normalizeTxHash, overLimitMessage,
  sourceOf, statusRefusal, txHashUsedMessage, txHashVariants,
  type ManualDepositPayload, type ManualDepositSource, type InflowClaimPayload,
} from './manualDepositSpec';
import { networkConfig, ALL_NETWORKS, isNetworkAllowed } from './networks';
import { usdCentsFromBaseUnits, formatBaseUnits } from './fundsMath';
import { inflowClaimFactsOf, inflowClaimSnapshotChanged, type InflowClaimFacts } from './reconExceptionInflowSpec';
import { fromMinorUnits, ACCOUNT_CURRENCY } from './money';
import { tenantById } from './tenant';
import { withTxRetry } from './txRetry';
import { writeRejectionAudit } from './audit';
import { riskFlagType } from './riskTypeLabels';

/**
 * **人工入账的执行层**(战役「风控与审计整改」T11,PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.1)。
 *
 * ── 这是什么 ────────────────────────────────────────────────────────────────
 * 人工入账 = 由**人的输入**决定入账金额、而链上 / 通道没有凭据在验的入口。此前有**四套**各写各的闸:
 * 后台「确认到账」(法币 / 加密)· 结算导入 · 手工补记 · 向 SGPay 反查 —— 护栏参差(有的无上限、有的原因选填、
 * 已失败 / 已过期的单子能被入账、补记的哈希只在本租户内判重)。现在收成**一套**:
 *   · 路由只调 `manualDeposit.ts` 的入口(提交 = 校验 + 审批闸 + 执行);
 *   · **审批执行器只调本文件的 `runManualDeposit`**,一行判定都不抄(复制一份必然漂移,
 *     漂移的形态是「走审批的人工入账和不走审批的账本长得不一样」);
 *   · 入账本身仍由 `creditFiatDeposit` / `confirmCryptoDeposit` / `creditCryptoTransfer` 做,**记账形状、幂等锚一字未改**。
 *
 * ── 沿革(手工补记为什么需要和「调整用户余额」同一档的护栏,2026-08-30)────────────────
 * 两条路**功能等价**:都是凭操作员输入把余额造出来,没有任何外部凭证在验。「补的是链上真实到账」只是**意图**,
 * 不是保证 —— 金额、地址、交易号全由人手填,系统这一侧没有任何东西去链上核实过(核实进 roadmap,D-326 Q2)。
 * 所以护栏只能长在它自己身上:原因必填 · 单笔上限 · 审批闸 · 全平台判重 · 留痕 · 风控标记等人复核。
 *
 * ── 五种来源各自的闸(PRD §3.1 表)──────────────────────────────────────────
 *   来源            金额从哪来            上限   原因   审批闸  额外规则
 *   法币确认到账    实到金额(不填=下单)   ✅     必填   ✅      只许 CREATED / CONFIRMING
 *   加密确认到账    下单金额              ✅     必填   ✅      必带链上哈希;只许 CREATED / CONFIRMING
 *   结算导入        每行金额              ✅逐行 必填   ✅整批  执行时逐行复检,不过的行跳过、不中断整批
 *   手工补记        运营填的金额          ✅     必填   ✅      必带链上哈希
 *   SGPay 反查      通道实到金额          ❌     不要求 ❌      只许 CREATED / CONFIRMING / EXPIRED;必留痕(在 `manualDeposit.ts`)
 *
 * ── 三条承重口径 ────────────────────────────────────────────────────────────
 * ① **上限在执行那一刻读**(走审批的也是):挂起期间被调低就该拒,不因走了审批而豁免;
 * ② **链上哈希全平台只入一次,查两次**:提交(或闸关时直接执行)时一次;**入账事务的锁内再查一次**
 *    (等批的几天里同一个哈希可能被别的单用掉)—— 经 `DepositCreditGuard` 传进入账函数,自动路径不传、行为不变;
 * ③ **`manual_credit` 风控标记**跟着业务走(本文件),四种人工来源入账成功都落 —— 走审批的也覆盖;SGPay 反查不落(金额来自通道)。
 */

/** 人工入账入口的业务拒绝。继承 `DepositError`:路由与审批执行器按业务错处理,不会走出 HTTP 500。 */
export class ManualDepositError extends DepositError {}

export interface ManualRunCtx {
  tenantId: string;
  /** 账本 / 审计里的「谁做的」。走审批时是**提交人**(决定金额的是他)。 */
  actorLabel: string;
  ip?: string;
}

// ── 结果 ────────────────────────────────────────────────────────────────────
export interface ConfirmResult {
  source: 'fiat_confirm' | 'crypto_confirm';
  orderId: string; status: string; reconStatus: string; usdCents: bigint;
}
export interface ManualCreditResult {
  source: 'manual';
  status: 'credited' | 'confirming' | 'skipped';
  orderId?: string; usdCents: bigint; reason?: string;
}
// 结算导入(settlement_import)已于 T5(战役「对账优化」,2026-09-25)改只读核对,不再走这个执行层 ——
// `ManualRunResult` 因此不再有它那一支;判定与落库全在 `reconStatementSpec.ts` / `reconStatementImport.ts`。
export type ManualRunResult = ConfirmResult | ManualCreditResult;

// ── 小工具 ──────────────────────────────────────────────────────────────────
function need(raw: unknown, message: string): string {
  const v = typeof raw === 'string' ? raw.trim() : '';
  if (!v) throw new ManualDepositError(message);
  return v;
}

const DECIMAL_RE = /^\d+(\.\d+)?$/;

async function limitCents(tenantId: string): Promise<bigint> {
  // **上限在执行这一刻读**(不是提交那一刻):挂起期间被调低的话,这里就该拒。
  return manualCreditLimits(await tenantById(tenantId)).maxPerTxCents;
}

/** 这个链上哈希此前有没有入过账(任何租户)。**跨租户查询**,登记在 `crossTenantSweeps.ts`;只返回「用过 / 没用过」。 */
export async function findTxHashUse(
  db: Pick<Prisma.TransactionClient, 'depositOrder'>, hash: string,
): Promise<{ id: string; tenantId: string } | null> {
  return db.depositOrder.findFirst({
    // CREDITED 与 REVERSED 都算「入过账」:被冲正的那笔链上资金已经进过一次账,换个订单再入等于同一笔钱第二次。
    where: { txHash: { in: txHashVariants(hash) }, status: { in: ['CREDITED', 'REVERSED'] } },
    select: { id: true, tenantId: true },
  });
}

/** 人工入账的哈希闸(入账事务内):先取「按哈希」的 advisory 锁,再查全平台。锁与查询都在入账事务里,批准后执行也走这一道。 */
export function txHashGuard(actorTenantId: string, hash: string): DepositCreditGuard {
  return async (tx) => {
    // 64 位 advisory 锁,键不带租户:同一个哈希在任何租户的并发入账都被串行,后到的看见先到的。
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`manual-deposit-txhash:${hash}`}, 0))`;
    const used = await findTxHashUse(tx, hash);
    if (used) throw new ManualDepositError(txHashUsedMessage(used, actorTenantId));
  };
}

/** 订单状态闸(入账事务内,订单行锁之后):判据 `statusRefusal` 与提交时那一次同一份。 */
export function orderStatusGuard(orderId: string, allowed: readonly string[]): DepositCreditGuard {
  return async (tx) => {
    const row = await tx.depositOrder.findUnique({ where: { id: orderId }, select: { status: true } });
    const refusal = statusRefusal(row?.status, allowed);
    if (refusal) throw new ManualDepositError(refusal);
  };
}

const allGuards = (...gs: DepositCreditGuard[]): DepositCreditGuard => async (tx) => {
  for (const g of gs) await g(tx);
};

/**
 * `manual_credit` 风控标记:凭人工输入造出的余额,**每一笔真的入了账的**都挂一条等人复核。只告警,绝不拦(软控决定)。
 *
 * 它长在执行层而不是路由:入口有两个 —— 运营直接点,与审批通过后由执行器调本层。副作用要和业务逻辑住在一起,
 * 留在某一个调用点 = 另一个调用点没有(2026-08-31 盘点 #6:走审批的补记曾因此不再挂标记,而闸恰恰是给最该被复核的那些笔开的)。
 * 吞异常:标记记不下来不该把已经入账的钱回滚掉(与审计相反的取舍 —— 审计在入账事务里,这条本就是 best-effort)。
 */
async function raiseManualCreditFlag(a: {
  tenantId: string; userId: string; source: ManualDepositSource; by: string; reason: string;
  usdCents: bigint; orderId?: string | null; detail?: Record<string, unknown>;
}): Promise<void> {
  await prisma.riskFlag.create({
    data: {
      tenantId: a.tenantId, userId: a.userId, type: riskFlagType('manual_credit'), severity: 'MEDIUM',
      detail: {
        // 金额写成人话的美元数(风控告警页把 detail 逐项列出来,「usdCents: 25000」运营读不出是多少钱)。
        source: a.source, by: a.by, reason: a.reason, amountUsd: `${fromMinorUnits(a.usdCents, ACCOUNT_CURRENCY)} USD`,
        orderId: a.orderId ?? null, ...(a.detail ?? {}),
      } as Prisma.InputJsonValue,
    },
  }).catch(() => {});
}

// ── 被拒留痕 ────────────────────────────────────────────────────────────────
interface Snap { order: DepositOrder | null; addressId?: string }

/** 被拒的人工入账写一条 `<动作>.rejected`(原因原文进 `rejectReason`),事务外尽力而为,拒绝本身不变。 */
export async function auditManualDepositRefusal(
  ctx: ManualRunCtx, p: ManualDepositPayload, message: string, snap: Snap = { order: null },
): Promise<void> {
  const src = sourceOf(p);
  if (src === 'fiat_confirm' || src === 'crypto_confirm') {
    const c = p as Extract<ManualDepositPayload, { orderId: string }>;
    const order = snap.order
      ?? await prisma.depositOrder.findFirst({ where: { id: c.orderId, tenantId: ctx.tenantId } }).catch(() => null);
    await writeRejectionAudit({
      tenantId: ctx.tenantId, actorLabel: ctx.actorLabel, action: 'deposit.credit',
      targetType: 'deposit', targetId: c.orderId, reason: message, ip: ctx.ip,
      metadata: {
        method: order?.method ?? null, amount: order?.requestedAmount ?? null, currency: order?.requestedCurrency ?? null,
        orderStatus: order?.status ?? null, reason: (c.reason ?? '').trim(),
      },
    });
    return;
  }
  if (src === 'settlement_import') {
    const s = p as Extract<ManualDepositPayload, { lines: unknown }>;
    await writeRejectionAudit({
      tenantId: ctx.tenantId, actorLabel: ctx.actorLabel, action: 'settlement.import', reason: message, ip: ctx.ip,
      metadata: { channel: s.channel, fileSource: s.fileSource, total: s.lines.length, reason: (s.reason ?? '').trim() },
    });
    return;
  }
  const m = p as Extract<ManualDepositPayload, { network: string }>;
  await writeRejectionAudit({
    tenantId: ctx.tenantId, actorLabel: ctx.actorLabel, action: 'deposit.manualCredit', reason: message, ip: ctx.ip,
    targetType: snap.addressId ? 'depositAddress' : undefined, targetId: snap.addressId,
    metadata: {
      network: m.network, txHash: m.txHash, toAddress: m.toAddress, amount: m.amount,
      logIndex: m.logIndex, reason: (m.reason ?? '').trim(),
    },
  });
}

// ══ ① 确认到账(法币 / 加密)══════════════════════════════════════════════════
type ConfirmPayload = Extract<ManualDepositPayload, { source: 'fiat_confirm' } | { source: 'crypto_confirm' }>;

interface ConfirmPlan {
  order: DepositOrder; reason: string; usdCents: bigint;
  /** 法币:运营填的实到金额(缺省 = 下单金额)。 */
  receivedAmount?: string;
  /** 加密:规整后的链上哈希。 */
  txHash?: string;
}

async function planConfirm(ctx: ManualRunCtx, p: ConfirmPayload, snap: Snap): Promise<ConfirmPlan> {
  const order = await prisma.depositOrder.findFirst({ where: { id: p.orderId, tenantId: ctx.tenantId } });
  if (!order) throw new ManualDepositError('充值订单不存在');
  snap.order = order;
  // 状态先于原因:状态不允许的单子,补上原因也入不了账 —— 先说这一句,别让运营填完原因才发现这张单根本不能入。
  const refusal = statusRefusal(order.status, MANUAL_CONFIRM_STATUSES);
  if (refusal) throw new ManualDepositError(refusal);
  const reason = need(p.reason, '请填写确认到账的原因 —— 这是凭人工判断给玩家加钱的动作,事后追责只能靠它');
  const cap = await limitCents(ctx.tenantId);

  if (p.source === 'fiat_confirm') {
    if (order.method !== 'FIAT') throw new ManualDepositError('订单不是法币充值');
    const receivedAmount = (p.receivedAmount ?? '').trim() || undefined;
    if (receivedAmount !== undefined && !DECIMAL_RE.test(receivedAmount)) throw new ManualDepositError('实到金额格式不正确');
    // **上限判定与入账用同一个函数算出的美元分**(`fiatCreditUsd`,`creditFiatDeposit` 也调它)。
    let calc;
    try { calc = fiatCreditUsd(order, { amount: receivedAmount }); } catch {
      throw new ManualDepositError('金额无法换算(订单金额格式不对或该币种没有汇率)');
    }
    if (!calc.ok) throw new ManualDepositError(calc.message);
    if (overManualCreditLimit(calc.usdCents, cap)) throw new ManualDepositError(overLimitMessage(calc.usdCents, cap));
    return { order, reason, usdCents: calc.usdCents, receivedAmount };
  }

  if (order.method !== 'CRYPTO') throw new ManualDepositError('订单不是加密充值');
  const txHash = normalizeTxHash(p.txHash);
  if (txHash.length < MIN_TX_HASH_LEN) {
    throw new ManualDepositError('加密订单确认到账必须填写链上交易哈希(在区块浏览器上核对这笔转账确实到了玩家的充值地址)');
  }
  let calc;
  try { calc = cryptoOrderUsd(order); } catch {
    throw new ManualDepositError('金额无法换算(订单金额格式不对或该币种没有汇率)');
  }
  if (!calc.ok) throw new ManualDepositError(calc.message);
  if (overManualCreditLimit(calc.usdCents, cap)) throw new ManualDepositError(overLimitMessage(calc.usdCents, cap));
  const used = await findTxHashUse(prisma, txHash);
  if (used) throw new ManualDepositError(txHashUsedMessage(used, ctx.tenantId));
  return { order, reason, usdCents: calc.usdCents, txHash };
}

async function creditConfirm(ctx: ManualRunCtx, p: ConfirmPayload, plan: ConfirmPlan): Promise<ConfirmResult> {
  const { order, reason } = plan;
  const audit = {
    tenantId: ctx.tenantId, actorLabel: ctx.actorLabel,
    action: 'deposit.credit', targetType: 'deposit', targetId: order.id,
    metadata: {
      method: order.method, amount: order.requestedAmount, currency: order.requestedCurrency, reason,
      ...(plan.receivedAmount ? { receivedAmount: plan.receivedAmount } : {}),
      ...(plan.txHash ? { txHash: plan.txHash } : {}),
      usdCents: plan.usdCents.toString(),
    },
    ...(ctx.ip ? { ip: ctx.ip } : {}),
  };
  let done: DepositOrder;
  if (p.source === 'fiat_confirm') {
    done = await withTxRetry(() => creditFiatDeposit({
      orderId: order.id, tenantId: ctx.tenantId, payerRef: order.payerRef ?? undefined, via: 'manual',
      receivedAmount: plan.receivedAmount, audit,
      guard: orderStatusGuard(order.id, MANUAL_CONFIRM_STATUSES),
    }));
  } else {
    done = await withTxRetry(() => confirmCryptoDeposit({
      orderId: order.id, txHash: plan.txHash!, amount: order.requestedAmount, audit,
      guard: allGuards(orderStatusGuard(order.id, MANUAL_CONFIRM_STATUSES), txHashGuard(ctx.tenantId, plan.txHash!)),
    }));
  }
  await raiseManualCreditFlag({
    tenantId: ctx.tenantId, userId: order.userId, source: p.source, by: ctx.actorLabel, reason,
    usdCents: plan.usdCents, orderId: order.id,
    detail: { method: order.method, ...(plan.txHash ? { txHash: plan.txHash } : {}) },
  });
  return { source: p.source, orderId: done.id, status: done.status, reconStatus: done.reconStatus, usdCents: plan.usdCents };
}

// ══ ② 手工补记(按链上哈希)════════════════════════════════════════════════════
type ManualPayload = Extract<ManualDepositPayload, { network: string }>;

interface ManualPlan {
  reason: string; txHash: string; network: DepositNetwork;
  cfg: ReturnType<typeof networkConfig>; token: NonNullable<ReturnType<typeof networkConfig>['payoutToken']>;
  baseUnits: bigint; usdCents: bigint; addressId: string; userId: string;
}

async function planManual(ctx: ManualRunCtx, p: ManualPayload, snap: Snap): Promise<ManualPlan> {
  const reason = need(p.reason, '请填写补记原因');
  if (!ALL_NETWORKS.includes(p.network as DepositNetwork)) throw new ManualCreditError('不支持的网络');
  const txHash = normalizeTxHash(p.txHash);
  if (txHash.length < MIN_TX_HASH_LEN) throw new ManualCreditError('请填写链上交易哈希');
  const network = p.network as DepositNetwork;
  const cfg = networkConfig(network);
  const addr = await prisma.depositAddress.findUnique({
    where: { family_address: { family: cfg.family, address: p.toAddress } },
  });
  if (!addr || addr.tenantId !== ctx.tenantId) throw new ManualCreditError('地址不属于本租户');
  snap.addressId = addr.id; // 只有确认地址属于本租户之后,拒绝审计才带得上它的 id

  // **补记必须指名币种**(2026-09-01 盘点 F7):一条链上现在有多个币,小数位还不同(USDT/USDC 6 位、DAI 18 位)。
  // 按「这条链的」取的话,一笔 DAI 会被当成 6 位算 —— 金额直接放大一万亿倍。没指定就退回这条链的出款代币。
  const token = cfg.payoutToken;
  if (!token) throw new ManualCreditError('这条链上没有可补记的代币');
  const baseUnits = manualCreditBaseUnits(p.amount, token.decimals);
  const usdCents = usdCentsFromBaseUnits(baseUnits, token.decimals);

  const cap = await limitCents(ctx.tenantId);
  if (overManualCreditLimit(usdCents, cap)) throw new ManualCreditError(overLimitMessage(usdCents, cap));

  // 同一笔链上转账只许入一次 —— **全平台**(不是只看本租户):logIndex 由人填,同一个假交易号配 0/1/2… 就能反复补;
  // 同一个哈希换个租户也不能再入。所以按 **txHash 整体**判重,不看 logIndex、不看租户。
  const used = await findTxHashUse(prisma, txHash);
  if (used) throw new ManualCreditError(txHashUsedMessage(used, ctx.tenantId));
  return { reason, txHash, network, cfg, token, baseUnits, usdCents, addressId: addr.id, userId: addr.userId };
}

async function creditManual(ctx: ManualRunCtx, p: ManualPayload, plan: ManualPlan, snap: Snap): Promise<ManualCreditResult> {
  const result = await withTxRetry(() => creditCryptoTransfer({
    network: plan.network, token: plan.token, txHash: plan.txHash, logIndex: p.logIndex,
    toAddress: p.toAddress, baseUnits: plan.baseUnits, confirmations: plan.cfg.confirmations,
    // 审计**与入账同一个事务**(T17):写不进去 → 入账整体回滚。只在真的入了账时写(`skipped` / `confirming` 不写)。
    audit: {
      tenantId: ctx.tenantId, actorLabel: ctx.actorLabel, action: 'deposit.manualCredit',
      targetType: 'depositAddress', targetId: plan.addressId,
      // **原因进审计**:只记金额与交易号的话,一次凭空补记与一次正常补账长得一模一样。
      metadata: { network: p.network, txHash: plan.txHash, amount: p.amount, reason: plan.reason, result: 'credited' },
      ...(ctx.ip ? { ip: ctx.ip } : {}),
    },
    // 入账前复检(事务内,先于任何记账):哈希 advisory 锁 + 全平台再查一次。走审批的,这是「批准后执行时」的那次。
    guard: txHashGuard(ctx.tenantId, plan.txHash),
  }));
  if (result.status === 'credited') {
    await raiseManualCreditFlag({
      tenantId: ctx.tenantId, userId: plan.userId, source: 'manual', by: ctx.actorLabel, reason: plan.reason,
      usdCents: plan.usdCents, orderId: result.orderId,
      detail: { network: p.network, txHash: plan.txHash, amount: p.amount },
    });
  } else {
    // 没真的入账(低于最低额 / 确认数不足 / 已被别处入账):动作没成,不能只在返回值里悄悄带一句。
    await auditManualDepositRefusal(
      ctx, p, `未入账(${result.status}${result.reason ? `:${result.reason}` : ''})`, snap,
    );
  }
  return { source: 'manual', status: result.status, orderId: result.orderId, usdCents: plan.usdCents, reason: result.reason };
}

// ══ 入口 ═════════════════════════════════════════════════════════════════════
/**
 * 提交时的**预检**:只校验、不入账。与执行时**同一份判定**(`plan*`),所以运营在提交那一刻就能看到
 * 「超上限 / 没填原因 / 没带哈希 / 状态不对 / 哈希已用过」,而不是等批准后才在审批结果里失败。
 * 被拒写一条 `.rejected`。
 */
export async function checkManualDeposit(ctx: ManualRunCtx, p: ManualDepositPayload): Promise<void> {
  const snap: Snap = { order: null };
  try {
    const src = sourceOf(p);
    if (src === 'fiat_confirm' || src === 'crypto_confirm') await planConfirm(ctx, p as ConfirmPayload, snap);
    // 结算导入(settlement_import)已改只读核对(T5):不再有新提交能走到这里
    // (`manualDeposit.ts` 的 `ManualDepositRequest` 已不含 `kind: 'settlement'`)——这条防御性分支
    // 只为了让 `ManualDepositPayload`(仍含该 zod 变体,读在途在途审批单要用)在这里也有明确归宿。
    else if (src === 'settlement_import') throw new ManualDepositError('结算导入已改为只读核对,本审批不再入账');
    else await planManual(ctx, p as ManualPayload, snap);
  } catch (e) {
    if (e instanceof DepositError) await auditManualDepositRefusal(ctx, p, e.message, snap);
    throw e;
  }
}

/**
 * **执行**一笔人工入账(闸关时提交直接调它;审批通过后由审批执行器调它)。
 * 每次都重新过一遍判定 —— 上限读执行这一刻的配置、状态与哈希在入账事务的锁内再判。
 * 业务拒绝(`DepositError` 及其子类)写 `.rejected` 后原样再抛:直接点得到原因,走审批的转 FAILED 并带着这句原因。
 */
export async function runManualDeposit(ctx: ManualRunCtx, p: ManualDepositPayload): Promise<ManualRunResult> {
  const snap: Snap = { order: null };
  try {
    const src = sourceOf(p);
    if (src === 'fiat_confirm' || src === 'crypto_confirm') {
      const c = p as ConfirmPayload;
      return await creditConfirm(ctx, c, await planConfirm(ctx, c, snap));
    }
    if (src === 'settlement_import') {
      // 在途审批单(批准闸开着时提交、还没被批准执行的那些)—— 批准执行到这里时一律拒绝、
      // 不入账(D-414 ④,T5)。`auditManualDepositRefusal` 的 settlement_import 分支写 `.rejected`。
      throw new ManualDepositError('结算导入已改为只读核对,本审批不再入账');
    }
    const m = p as ManualPayload;
    return await creditManual(ctx, m, await planManual(ctx, m, snap), snap);
  } catch (e) {
    if (e instanceof DepositError) await auditManualDepositRefusal(ctx, p, e.message, snap);
    throw e;
  }
}

// ══ ③ 不明来款认领给玩家(T12a,战役「对账优化」,D-583 / D-586)═══════════════════════
//
// 金额 · 代币 · 哈希 · logIndex **全部取自差错单的链上快照**(`reconExceptionInflowSpec.inflowClaimFactsOf`),运营只选玩家。
// 闸(PO 定 C,D-586):单笔 ≤ 人工入账单笔上限(**执行那一刻读**)→ 跟租户审批总开关走;超过上限 → **不拒绝、一律强制审批**
// (不读总开关,提交人不能自批)—— 判「超没超」在提交侧(`inflowClaim.ts`);这里的 `approved` 为否时再按执行这一刻的上限判一次,
// 挂起期间 / 提交到执行之间上限被调低的,没走审批就不许入。
// 不重复入账:沿用手工补记的两道(同一哈希全平台只入一次 + 入账事务内按哈希加锁再查,`txHashGuard`),**另加一道建单锁**
// (同一把哈希锁下查「全平台入过没有 / 本租户有没有正在认领的单」再建单)—— 两个运营并发认领,后到的连订单都建不出来。
// 记账:新建一张该玩家的加密充值单(代币 = 快照里的代币,不是这条链的出款币),经 `confirmCryptoDeposit` 入账 ——
// 分录形状与幂等键(`deposit:credit:<订单号>`,D20 已登记格式)与运营确认到账完全相同,不另造形状。

export interface InflowClaimPlan {
  exceptionId: string; userId: string; username: string; playerNo: string | null; reason: string;
  facts: InflowClaimFacts; network: DepositNetwork; token: NonNullable<ReturnType<typeof networkConfig>['payoutToken']>;
  /** 代币数量(人读写法,按快照的代币精度格式化)。 */
  human: string;
  /** 本笔入账美元分 —— 与 `confirmCryptoDeposit` 入账用的是同一个函数(`cryptoOrderUsd`)。 */
  usdCents: bigint;
  /** 执行这一刻读的人工入账单笔上限(0 = 不限)。 */
  capCents: bigint;
  overLimit: boolean;
}

export interface InflowClaimResult {
  source: 'unidentified_claim';
  status: 'credited';
  orderId: string; userId: string; usdCents: bigint;
  /** true = 这笔早在上一次认领时就入过账了(上次关单失败),这次只补关单,没有再入一次。 */
  recovered: boolean;
}

/** 本租户里「正在认领」的单超过这么久还停在待付款,视为上次认领中途断了(进程重启等),允许新的认领接手。 */
const CLAIM_INFLIGHT_STALE_MS = 10 * 60_000;

async function auditInflowClaimRefusal(ctx: ManualRunCtx, p: InflowClaimPayload, message: string): Promise<void> {
  await writeRejectionAudit({
    tenantId: ctx.tenantId, actorLabel: ctx.actorLabel, action: 'deposit.inflowClaim', reason: message, ip: ctx.ip,
    targetType: 'ReconException', targetId: p.exceptionId,
    metadata: { exceptionId: p.exceptionId, userId: p.userId, reason: (p.reason ?? '').trim() },
  });
}

/** 认领的**计划**:读差错单快照、校验代币与玩家、算美元分、读此刻的上限。只读,不入账。 */
export async function planInflowClaim(ctx: ManualRunCtx, p: InflowClaimPayload): Promise<InflowClaimPlan> {
  const ex = await prisma.reconException.findFirst({ where: { id: p.exceptionId, tenantId: ctx.tenantId } });
  if (!ex) throw new ManualDepositError('差错单不存在');
  if (ex.status !== 'OPEN' && ex.status !== 'CLAIMED') {
    throw new ManualDepositError(`这张差错单当前状态(${ex.status})不能认领 —— 只有待处理 / 处理中的不明来款单可以认领`);
  }
  const parsed = inflowClaimFactsOf(ex);
  if (!parsed.ok) throw new ManualDepositError(parsed.reason);
  const facts = parsed.facts;
  const reason = need(p.reason, '请填写认领原因 —— 这是凭人工判断把一笔来款入给玩家的动作,事后追责只能靠它');
  if (!ALL_NETWORKS.includes(facts.network as DepositNetwork)) throw new ManualDepositError(`不支持的网络:${facts.network}`);
  const network = facts.network as DepositNetwork;
  if (!isNetworkAllowed(network)) throw new ManualDepositError('这条链在当前环境不允许入账(测试网的币不入生产账)');
  // **代币按快照里的那个币**(不是这条链的出款币):一条链上多个币、小数位还可能不同,按链取会把金额算错。
  const token = networkConfig(network).tokens.find((t) => t.symbol === facts.tokenSymbol);
  if (!token) throw new ManualDepositError(`这笔来款的代币(${facts.tokenSymbol})不在这条链的可充值清单里,不能认领`);
  if (token.decimals !== facts.decimals) throw new ManualDepositError('快照里的代币精度与代币登记表不一致,不能认领');
  if (facts.tokenContract && facts.tokenContract.toLowerCase() !== token.contract.toLowerCase()) {
    throw new ManualDepositError('快照里的代币合约与登记表不一致,不能认领');
  }
  // 「批的是内容」:审批人看到的链上金额 / 代币 / 哈希,与执行这一刻单上的快照必须一致。
  if (inflowClaimSnapshotChanged({ baseUnits: p.baseUnits, tokenSymbol: p.tokenSymbol, txHash: p.txHash }, facts)) {
    throw new ManualDepositError('差错单上的链上金额 / 代币在提交之后变了,原申请作废,请核对后重新提交');
  }
  // **玩家只信本租户**:按 id + 会话租户查,别的租户的玩家 id 查不到。
  const user = await prisma.user.findFirst({ where: { id: p.userId, tenantId: ctx.tenantId }, select: { id: true, username: true, playerNo: true } });
  if (!user) throw new ManualDepositError('玩家不存在(只能认领给本租户的玩家)');
  const human = formatBaseUnits(facts.valueBaseUnits, token.decimals);
  let calc;
  try { calc = cryptoOrderUsd({ requestedAmount: human, requestedCurrency: token.symbol }); } catch {
    throw new ManualDepositError(`${token.symbol} 没有汇率,不能认领`);
  }
  if (!calc.ok) throw new ManualDepositError(calc.message);
  const capCents = await limitCents(ctx.tenantId);
  return {
    exceptionId: ex.id, userId: user.id, username: user.username, playerNo: user.playerNo, reason,
    facts, network, token, human, usdCents: calc.usdCents, capCents, overLimit: overManualCreditLimit(calc.usdCents, capCents),
  };
}

/** 这张差错单此前认领时**已入账**的那张订单(上次关单失败时用它补关单,不再入第二次)。只查本租户。 */
async function creditedClaimOrderOf(tenantId: string, exceptionId: string): Promise<{ id: string; userId: string } | null> {
  return prisma.depositOrder.findFirst({
    where: { tenantId, status: 'CREDITED', metadata: { path: ['claimExceptionId'], equals: exceptionId } },
    select: { id: true, userId: true },
  });
}

/**
 * 提交时的**预检**(只校验、不入账):计划 + 「上次已入账只差关单」+ 哈希入过账没有。被拒写 `deposit.inflowClaim.rejected`。
 * 返回计划与「是不是只差关单」—— 后者由提交侧直接走执行(不再进审批:钱已经入过了,审批挡不住任何东西)。
 */
export async function checkInflowClaim(ctx: ManualRunCtx, p: InflowClaimPayload): Promise<{ plan: InflowClaimPlan; recoverable: boolean }> {
  try {
    const plan = await planInflowClaim(ctx, p);
    const prior = await creditedClaimOrderOf(ctx.tenantId, plan.exceptionId);
    if (prior) {
      if (prior.userId !== plan.userId) throw new ManualDepositError(`这笔来款上次认领时已经入账给了另一位玩家(订单 ${prior.id}),只差关单;请选同一位玩家重试,或以「已补入账」关单`);
      return { plan, recoverable: true };
    }
    const used = await findTxHashUse(prisma, plan.facts.txHash);
    if (used) throw new ManualDepositError(txHashUsedMessage(used, ctx.tenantId));
    return { plan, recoverable: false };
  } catch (e) {
    if (e instanceof DepositError) await auditInflowClaimRefusal(ctx, p, e.message);
    throw e;
  }
}

/** 在「按哈希」的锁下建认领订单:全平台入过 → 拒;本租户有一张正在认领的 → 拒(过期的那张落 FAILED 再接手)。 */
async function createClaimOrder(ctx: ManualRunCtx, plan: InflowClaimPlan): Promise<DepositOrder> {
  const hash = plan.facts.txHash;
  return prisma.$transaction(async (tx) => {
    // 与 `txHashGuard` 同一把锁(键不带租户):建单与入账都在它下面判,并发认领后到的一方看得见先到的。
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`manual-deposit-txhash:${hash}`}, 0))`;
    const used = await findTxHashUse(tx, hash);
    if (used) throw new ManualDepositError(txHashUsedMessage(used, ctx.tenantId));
    const inflight = await tx.depositOrder.findFirst({
      where: { tenantId: ctx.tenantId, txHash: { in: txHashVariants(hash) }, status: 'CREATED', metadata: { path: ['source'], equals: 'unidentified_claim' } },
      select: { id: true, createdAt: true, metadata: true },
    });
    if (inflight) {
      if (Date.now() - inflight.createdAt.getTime() < CLAIM_INFLIGHT_STALE_MS) {
        throw new ManualDepositError('这笔来款正在被认领(另一位运营刚提交,还在入账中),请稍后刷新再看');
      }
      await tx.depositOrder.updateMany({
        where: { id: inflight.id, tenantId: ctx.tenantId, status: 'CREATED' },
        data: { status: 'FAILED', metadata: { ...(inflight.metadata as Record<string, unknown>), failedReason: '上一次认领中途中断,已由新的认领接手' } as Prisma.InputJsonValue },
      });
    }
    return tx.depositOrder.create({
      data: {
        tenantId: ctx.tenantId, userId: plan.userId, method: 'CRYPTO', channel: plan.network.toLowerCase(), status: 'CREATED',
        address: plan.facts.to, network: plan.network, tokenContract: plan.token.contract, txHash: hash, logIndex: plan.facts.logIndex,
        receivedBaseUnits: plan.facts.valueBaseUnits, requestedCurrency: plan.token.symbol, requestedAmount: plan.human,
        metadata: { source: 'unidentified_claim', claimExceptionId: plan.exceptionId, claimedBy: ctx.actorLabel } as Prisma.InputJsonValue,
      },
    });
  });
}

/**
 * **执行**认领入账(闸关且 ≤ 上限时提交直接调;审批通过后由认领编排调,`approved: true`)。
 * 每次重新过一遍计划(快照 / 代币 / 玩家 / 此刻上限);上次已入账只差关单的,直接返回那张单(`recovered`),不入第二次。
 * 业务拒绝写 `deposit.inflowClaim.rejected` 后原样再抛。**不关差错单**——那一步在认领编排里(差错体系文件不许反向 import 本层)。
 */
export async function runInflowClaimCredit(ctx: ManualRunCtx, p: InflowClaimPayload, opts: { approved: boolean }): Promise<InflowClaimResult> {
  try {
    const plan = await planInflowClaim(ctx, p);
    const prior = await creditedClaimOrderOf(ctx.tenantId, plan.exceptionId);
    if (prior) {
      if (prior.userId !== plan.userId) throw new ManualDepositError(`这笔来款上次认领时已经入账给了另一位玩家(订单 ${prior.id}),只差关单;请选同一位玩家重试,或以「已补入账」关单`);
      return { source: 'unidentified_claim', status: 'credited', orderId: prior.id, userId: prior.userId, usdCents: plan.usdCents, recovered: true };
    }
    // **上限在执行这一刻读**:没走审批的,超了就不许入(提交到执行之间被调低也算)。走了审批的不再拦 —— 超上限的本来就是要审批才入。
    if (!opts.approved && plan.overLimit) {
      throw new ManualDepositError(`${overLimitMessage(plan.usdCents, plan.capCents, '不明来款认领')} —— 超过上限的认领必须经另一个人审批`);
    }
    const order = await createClaimOrder(ctx, plan);
    let done: DepositOrder;
    try {
      done = await withTxRetry(() => confirmCryptoDeposit({
        orderId: order.id, txHash: plan.facts.txHash, amount: plan.human,
        // 审计**与入账同一个事务**(T17):写不进去 → 入账整体回滚。
        audit: {
          tenantId: ctx.tenantId, actorLabel: ctx.actorLabel, action: 'deposit.inflowClaim', targetType: 'deposit', targetId: order.id,
          metadata: {
            exceptionId: plan.exceptionId, userId: plan.userId, network: plan.network, txHash: plan.facts.txHash, logIndex: plan.facts.logIndex,
            token: plan.token.symbol, amount: plan.human, usdCents: plan.usdCents.toString(), reason: plan.reason, approved: opts.approved,
          },
          ...(ctx.ip ? { ip: ctx.ip } : {}),
        },
        // 入账事务内、订单行锁之后:订单还得是待付款(没被别人抢先处理)+ 哈希锁下全平台再查一次。
        guard: allGuards(orderStatusGuard(order.id, ['CREATED']), txHashGuard(ctx.tenantId, plan.facts.txHash)),
      }));
    } catch (e) {
      // 没入成:这张刚建的待付款单落 FAILED(已入账的不会被这条条件更新碰到),原因写进 metadata。
      await prisma.depositOrder.updateMany({
        where: { id: order.id, tenantId: ctx.tenantId, status: 'CREATED' },
        data: { status: 'FAILED', metadata: { ...(order.metadata as Record<string, unknown>), failedReason: e instanceof Error ? e.message : '入账失败' } as Prisma.InputJsonValue },
      }).catch(() => {});
      throw e;
    }
    if (done.status !== 'CREDITED') throw new ManualDepositError(`认领订单没有入账(状态 ${done.status}),请刷新后核对`);
    await raiseManualCreditFlag({
      tenantId: ctx.tenantId, userId: plan.userId, source: 'unidentified_claim', by: ctx.actorLabel, reason: plan.reason,
      usdCents: plan.usdCents, orderId: done.id,
      detail: { exceptionId: plan.exceptionId, network: plan.network, txHash: plan.facts.txHash, token: plan.token.symbol, amount: plan.human },
    });
    return { source: 'unidentified_claim', status: 'credited', orderId: done.id, userId: plan.userId, usdCents: plan.usdCents, recovered: false };
  } catch (e) {
    if (e instanceof DepositError) await auditInflowClaimRefusal(ctx, p, e.message);
    throw e;
  }
}

/** 审批结果里给审批人看的摘要(executedMeta)。 */
export function executedMetaOf(r: ManualRunResult): Record<string, unknown> {
  switch (r.source) {
    case 'manual':
      return { status: r.status, orderId: r.orderId ?? null };
    default:
      return { status: r.status, orderId: r.orderId };
  }
}
