import 'server-only';
import { prisma } from './prisma';
import { sendToOperator } from './notifications';
import { listPermissionHolders, listTenantSupers } from './permissionHolders';
import { isInstanceMode } from './deploymentMode';
import { escalation2AtFrom, PARKED_ESCALATE_DAYS } from './reconExceptionSpec';
import { writeAudit } from './audit';
import { syncReviewOutcome, autoClearException, ReconExceptionConflictError } from './reconExceptions';
import {
  selfHealVerdict, selfHealGateOpen, SELF_HEAL_RESOLVER_KINDS, parseAwaitingCreditLines,
  type AwaitingCreditFacts, type OursMissingFacts, type TheirsMissingFacts, type PayoutTheirsMissingFacts, type SelfHealVerdict,
} from './reconExceptionSelfHealSpec';
// T19b:客服代建的 `player_claim_unverified` 单的事实(含按节奏重新点查)。那个文件只建单 / 写笔记,不反向 import 本文件。
import { refreshSupportClaimForSelfHeal, type SupportClaimQueries, type SupportClaimRetryBudget } from './reconExceptionSupportClaim';
import { SUPPORT_CLAIM_RETRY_BUDGET_PER_ROUND } from './reconExceptionSupportClaimSpec';
import { lineIdsToUsdCents } from './reconExceptionLineUsd';
import { backfillStockExceptions, type StockBackfillSummary } from './reconStockBackfill';
import { ledgerLinkCheckForOrder, defaultPointQuery, parsePayoutLogRefIndex, orderIdForNoIndexSnapshot, type PointQuery } from './cryptoRecon';
import { payoutBaseUnits } from './fundsMath';
import { gatherD05SelfHealFacts } from './fiatRecon';
import { D05_RECHECK_DEDUPE_PREFIX } from './fiatReconSpec';
import { gatherReconUnbalancedFacts } from './reconBalanceSheetRead';

/**
 * 对账差错台 · 升级与告警(T3 第②段第3条,PRD §4.4 · §4.13 前三类;T30 加第 5 步;
 * T37 在最前面加「0′ 自愈」)。`src/lib/scheduler.ts` 的 `recon-exception-escalate` 任务
 * (每 10 分钟一轮)调这里的 {@link runReconExceptionEscalationSweep}。第 5 步(复核结局同步)调
 * `reconExceptions.syncReviewOutcome`(T41 起单张同步住在那里:审批驳回当场经 `recon.exceptionClose.onRejected`
 * 调同一个函数,这里的一轮是兜底 —— 崩溃 / 撤回 / 过期 / 执行失败)。勘误:原写「T4 打开详情页时调用」,全仓从来
 * 没有这处调用(T41 走查发现)。「0′ 自愈」单独导出 {@link selfHealOpenExceptions} 给 E2E 按自己的夹具租户调用。
 *
 * **幂等做法**:每一类都是「先条件更新水位字段(带 `version` 乐观锁)→ 更新成功才发通知」
 * ——**claim-before-send**,不是反过来。两轮并发时,同一张单的条件更新只有一次能命中
 * (Postgres 的 `UPDATE … WHERE version = X` 在并发下天然只放行一个),没抢到的那一轮
 * 直接跳过、不发通知。重跑同理:已经写过水位的行不会再匹配 WHERE 条件。
 * **不写任何无 `tenantId` 的全局单例行**(L-170)——「一般单每日汇总」复用行上已有的
 * `notifiedAt`(CRITICAL 用它记「新严重单已告警」,NORMAL 用它记「上次日汇总时间」,
 * 两者互斥于不同 severity 的行,不会互相踩)。
 */

const DAY_MS = 24 * 3_600_000;

export interface ReconEscalationSummary {
  parkedPromoted: number;
  newSevereGroupsNotified: number;
  newSevereExceptionsNotified: number;
  dailyNormalTenantsNotified: number;
  dailyNormalExceptionsNotified: number;
  escalation1Notified: number;
  escalation2Marked: number;
  escalation2Notified: number;
  /** 待复核单的审批结局同步(T30):驳回 / 过期 / 撤销 / 执行失败 → 退回处理中的条数。 */
  reviewReturnedToProcessing: number;
  /** 系统自愈(T37,「0′」步)成功自动关闭的条数。 */
  selfHealed: number;
  /** 系统自愈判定「受阻」、写了受阻笔记(或原因未变、跳过重复写)的条数。 */
  selfHealBlocked: number;
  /** 系统自愈时撞上乐观锁冲突(运营恰好同时处理了)、跳过的条数。 */
  selfHealConflicts: number;
  /** 系统自愈本轮撞到分页硬上限(返修一轮,见 `selfHealOpenExceptions`),还有没扫到的单子。 */
  selfHealTruncated: boolean;
  /** 三类存量差错自动补建(T36,「0」步,排在自愈之前)按来源×细类的计数。 */
  stockBackfill: StockBackfillSummary;
}

function emptySummary(): ReconEscalationSummary {
  return {
    parkedPromoted: 0, newSevereGroupsNotified: 0, newSevereExceptionsNotified: 0,
    dailyNormalTenantsNotified: 0, dailyNormalExceptionsNotified: 0,
    escalation1Notified: 0, escalation2Marked: 0, escalation2Notified: 0,
    reviewReturnedToProcessing: 0,
    selfHealed: 0, selfHealBlocked: 0, selfHealConflicts: 0, selfHealTruncated: false,
    stockBackfill: {
      suspense: { created: 0, skipped: 0, failed: 0, truncated: false },
      sgpayAmountDiff: { created: 0, skipped: 0, failed: 0, truncated: false },
      sgpayOursMissing: { created: 0, skipped: 0, failed: 0, truncated: false },
      sweep: { created: 0, skipped: 0, failed: 0, truncated: false },
    },
  };
}

function groupBy<T, K>(rows: T[], keyOf: (r: T) => K): Map<K, T[]> {
  const m = new Map<K, T[]>();
  for (const r of rows) {
    const k = keyOf(r);
    const arr = m.get(k);
    if (arr) arr.push(r); else m.set(k, [r]);
  }
  return m;
}

// ── 0′ 系统自愈(T37)────────────────────────────────────────────────────────

export interface SelfHealSummary {
  healed: number;
  blocked: number;
  conflicts: number;
  /** 本轮撞到分页硬上限(见 `selfHealOpenExceptions`),还有没扫到的单子。 */
  truncated: boolean;
}

function emptySelfHealSummary(): SelfHealSummary {
  return { healed: 0, blocked: 0, conflicts: 0, truncated: false };
}

/** 每轮默认页大小(单页 `take`,不是本轮总处理上限——见下方 `MAX_PAGES`)。 */
const DEFAULT_PAGE_SIZE = 500;
/** 每轮翻页硬上限:默认页大小下等于 10,000 张,撞到就置 `truncated` 并 `console.warn`,
 *  不是无声吞掉——见 `selfHealOpenExceptions` 头部注释「取单为什么改成游标分页」。 */
const MAX_PAGES = 20;

/**
 * `awaiting_credit` 判据要看的事实(纯层 `AwaitingCreditFacts` 的形状)——直接读 `prisma`
 * (与差错台其余文件一样,不 import `deposits.ts` / `manualDeposit.ts` 等记账执行层,
 * `test/reconExceptionImportGuard.test.ts` 按传递 import 钉着)。
 * 外部项合计与换算成美元分,调共用函数 `reconExceptionLineUsd.lineIdsToUsdCents`
 * (与 T5 判定、T34 人工配对同一份判据 —— 返修一轮把此前 T34/T37 两处各自内联的同一段
 * 收敛成了这一个共用文件,不许再各写一份)。
 */
async function gatherAwaitingCreditFacts(
  tenantId: string, orderId: string | null, theirsSnapshot: unknown,
): Promise<AwaitingCreditFacts> {
  if (!orderId) return { orderFound: false, reason: '这张单没有关联订单,无法核实是否已入账' };
  const order = await prisma.depositOrder.findFirst({
    where: { id: orderId, tenantId },
    select: { status: true, creditedUsdCents: true, channel: true, requestedAmount: true, requestedCurrency: true, metadata: true },
  });
  if (!order) return { orderFound: false, reason: '关联订单不存在或不属于本租户' };
  if (order.status === 'CREATED' || order.status === 'CONFIRMING') {
    return { orderFound: true, orderStatus: order.status };
  }
  if (order.status !== 'CREDITED') {
    return { orderFound: true, orderStatus: order.status as 'EXPIRED' | 'FAILED' | 'REVERSED' };
  }
  const creditedUsdCents = order.creditedUsdCents;
  const lines = parseAwaitingCreditLines(theirsSnapshot);
  if (!lines) {
    return {
      orderFound: true, orderStatus: 'CREDITED', creditedUsdCents,
      theirs: { ok: false, reason: '差错单快照里取不到外部项(theirsSnapshot.lines)' },
    };
  }
  const lineIds = lines.map((l) => l.lineId);
  const lineUsd = await lineIdsToUsdCents(tenantId, {
    channel: order.channel, requestedAmount: order.requestedAmount, requestedCurrency: order.requestedCurrency, metadata: order.metadata,
  }, lineIds);
  if (!lineUsd.ok) {
    return { orderFound: true, orderStatus: 'CREDITED', creditedUsdCents, theirs: { ok: false, reason: lineUsd.reason } };
  }
  return { orderFound: true, orderStatus: 'CREDITED', creditedUsdCents, theirs: { ok: true, usdCents: lineUsd.usdCents } };
}

/**
 * D01 `ours_missing` 判据要看的事实(T8a 第③段):按 `theirsSnapshot` 里的 `txHash`/`logIndex`
 * (建单时原样写进去的链上事实,见 `cryptoRecon.ts` 的 ②③④ 观测分类段)精确查有没有对应订单
 * 出现;出现且已入账再调 `ledgerLinkCheckForOrder`(与 D20 建单同一份判定,不重写一遍)。
 * 〔T8h-1:快照**没有事件序号**(TRON 真实观测)时,原来按 `logIndex: null` 找订单 —— 我方单序号是入账记的 0,
 *   永远找不到,TRON 的误报单永远不会自己关。现在改调 `cryptoRecon.orderIdForNoIndexSnapshot`:与 D01 对单同一份
 *   「交易号 + 收款地址 + 代币合约」唯一匹配(一张单只配一次)。快照带序号(EVM)时查法一字未改。〕
 */
async function gatherOursMissingFacts(tenantId: string, theirsSnapshot: unknown): Promise<OursMissingFacts> {
  const snap = theirsSnapshot && typeof theirsSnapshot === 'object' && !Array.isArray(theirsSnapshot)
    ? theirsSnapshot as Record<string, unknown> : {};
  const txHash = typeof snap.txHash === 'string' ? snap.txHash : null;
  if (!txHash) return { orderFound: false };
  const logIndex = typeof snap.logIndex === 'number' ? snap.logIndex : null;
  const select = { id: true, status: true, channel: true, externalId: true, creditedUsdCents: true } as const;
  let order;
  if (logIndex !== null) {
    order = await prisma.depositOrder.findFirst({
      where: { tenantId, method: 'CRYPTO', txHash: { equals: txHash, mode: 'insensitive' }, logIndex },
      select,
    });
  } else {
    const orderId = await orderIdForNoIndexSnapshot(tenantId, snap);
    order = orderId ? await prisma.depositOrder.findFirst({ where: { id: orderId, tenantId }, select }) : null;
  }
  if (!order) return { orderFound: false };
  if (order.status !== 'CREDITED') {
    return { orderFound: true, orderStatus: order.status as 'CREATED' | 'CONFIRMING' | 'EXPIRED' | 'FAILED' | 'REVERSED' };
  }
  const check = await ledgerLinkCheckForOrder(tenantId, order);
  return { orderFound: true, orderStatus: 'CREDITED', ledgerLinked: check.verdict.outcome === 'consistent' };
}

/**
 * D01 `theirs_missing` 判据要看的事实(T8a 第③段):这类单子建单时就带着 `orderId`
 * (`d01DedupeKeyForOrder`),直接查订单现在的状态;还在 `CREATED`/`CREDITED` 才做一次
 * 真实点查(与生产判定同一个 `defaultPointQuery`,不另写一套)。
 */
async function gatherTheirsMissingFacts(
  tenantId: string, orderId: string | null, pointQueryFn: PointQuery,
): Promise<TheirsMissingFacts> {
  if (!orderId) return { orderFound: false };
  const order = await prisma.depositOrder.findFirst({
    where: { id: orderId, tenantId, method: 'CRYPTO' },
    select: { status: true, network: true, txHash: true, logIndex: true, receivedBaseUnits: true },
  });
  if (!order) return { orderFound: false };
  if (order.status === 'CONFIRMING' || order.status === 'EXPIRED' || order.status === 'FAILED' || order.status === 'REVERSED') {
    return { orderFound: true, orderStatus: order.status };
  }
  const status = order.status as 'CREATED' | 'CREDITED';
  if (!order.txHash || !order.network) return { orderFound: true, orderStatus: status, pointQuery: { lookupFailed: true } };
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
  if (!tenant) return { orderFound: false };
  const pointQuery = await pointQueryFn({
    tenant, network: order.network, txHash: order.txHash, logIndex: order.logIndex ?? null, receivedBaseUnits: order.receivedBaseUnits ?? 0n,
  });
  return { orderFound: true, orderStatus: status, pointQuery };
}

/**
 * D02 `theirs_missing` 判据要看的事实(T8b):按 `withdrawalId`(建单时原样写进去,
 * `d02DedupeKeyForWithdrawal`)精确查提现单**现在**的状态;`SENT`/`CONFIRMED` 都做一次真实
 * 点查(与生产判定同一个 `defaultPointQuery`,不另写一套)。**事实形状与 D01 的
 * `gatherTheirsMissingFacts`(充值订单)不同,不共用**——见 `reconExceptionSelfHealSpec.ts`
 * `payoutTheirsMissingVerdict` 头部注释(D-513 第8条)。
 *
 * ⚠️ **D-521 第一轮退回修复**:原实现 `CONFIRMED` 直接短路成 `heal`,不点查——被指出
 * `markDisputedPaid` 的 offchain 路径能让提现不经链上验证就到 `CONFIRMED`(`txHash` 可能是
 * `null`),这条路径恰好是本判据最该抓的那一类。现在 `CONFIRMED` 与 `SENT` 走同一套:
 * 没有 `txHash` → 交给纯层判 `blocked`;有 `txHash` → 点查,`logIndex` 优先从 `payoutLogRef`
 * 解析(`CONFIRMED` 单正常应该有,`confirmPayout` 写入的真实位置),解析不出时才传 `null`
 * (`defaultPointQuery` 对 `null` 一律判「核不了」,不做值匹配猜测——见该函数头注释)。
 */
async function gatherD02TheirsMissingFacts(
  tenantId: string, withdrawalId: string | null, pointQueryFn: PointQuery,
): Promise<PayoutTheirsMissingFacts> {
  if (!withdrawalId) return { withdrawalFound: false };
  const wd = await prisma.transaction.findFirst({
    where: { id: withdrawalId, tenantId, type: 'WITHDRAWAL' },
    select: { payoutStatus: true, network: true, txHash: true, payoutLogRef: true, metadata: true, payoutTokenDecimals: true, amount: true },
  });
  if (!wd) return { withdrawalFound: false };
  if (wd.payoutStatus !== 'CONFIRMED' && wd.payoutStatus !== 'SENT') {
    return { withdrawalFound: true, payoutStatus: wd.payoutStatus as 'DISPUTED' | 'FAILED' | 'STALLED' | 'QUEUED' | 'NONE' };
  }
  const payoutStatus = wd.payoutStatus;
  if (!wd.txHash || !wd.network || wd.payoutTokenDecimals == null) {
    return { withdrawalFound: true, payoutStatus, txHash: null };
  }
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
  if (!tenant) return { withdrawalFound: false };
  const meta = (wd.metadata as Record<string, unknown>) ?? {};
  const netCents = meta.netCents ? BigInt(meta.netCents as string) : wd.amount;
  const netBaseUnits = payoutBaseUnits(netCents, wd.payoutTokenDecimals);
  const logIndex = payoutStatus === 'CONFIRMED' ? parsePayoutLogRefIndex(wd.payoutLogRef) : null;
  const pointQuery = await pointQueryFn({
    tenant, network: wd.network, txHash: wd.txHash, logIndex, receivedBaseUnits: netBaseUnits,
  });
  return { withdrawalFound: true, payoutStatus, txHash: wd.txHash, pointQuery };
}

/**
 * 按细类(+ 维度,D01/D02 判据要用)分派要不要回查事实——没有判据的组合(细类没有判据,
 * 或维度不是该细类当前有判据的那个维度)不必为它们查库,直接把 `facts=undefined` 交给纯层,
 * 纯层的维度闸会先挡住(`selfHealVerdict` 的 `NEVER_SELF_HEAL_DIMENSIONS`)。
 */
async function computeSelfHealVerdict(row: SelfHealRow, pointQueryFn: PointQuery, claim: SupportClaimHealCtx): Promise<SelfHealVerdict> {
  // T19b:客服代建单(D01 加密 / D05 法币)。**先过前缀闸再回查** —— 回查会点查链上 / 通道,闸没开的单一次都不查;
  // 闸只有纯层 `selfHealGateOpen` 一份(`selfHealVerdict` 第一步调的也是它)。
  if (row.kind === 'player_claim_unverified' && (row.dimension === 'D01' || row.dimension === 'D05')) {
    const facts = selfHealGateOpen(row.kind, row.dimension, row.dedupeKey)
      ? await refreshSupportClaimForSelfHeal(row, { now: claim.now, budget: claim.budget, queries: claim.queries })
      : undefined;
    return selfHealVerdict(row.kind, facts, row.dimension, row.dedupeKey);
  }
  // T10a:D05 法币逐笔复核建的三类单(`D05:recheck:` 前缀)走 D05 专属回查(不发查单,用最近一次
  // 对方查单存证重判),不塞进下面 D01 的回查函数。存量补建的 D05 单(`D05:ours_missing:order:`)
  // 不回查,交给纯层按黑名单挡住(dedupeKey 一并传下去,纯层自己再按前缀判一次)。
  if (row.dimension === 'D05' && (row.kind === 'ours_missing' || row.kind === 'theirs_missing' || row.kind === 'status_diff')) {
    const facts = row.dedupeKey.startsWith(D05_RECHECK_DEDUPE_PREFIX) ? await gatherD05SelfHealFacts(row.tenantId, row.orderId) : undefined;
    return selfHealVerdict(row.kind, facts, row.dimension, row.dedupeKey);
  }
  if (row.kind === 'awaiting_credit') {
    const facts = await gatherAwaitingCreditFacts(row.tenantId, row.orderId, row.theirsSnapshot);
    return selfHealVerdict(row.kind, facts, row.dimension);
  }
  if (row.kind === 'ours_missing' && row.dimension === 'D01') {
    const facts = await gatherOursMissingFacts(row.tenantId, row.theirsSnapshot);
    return selfHealVerdict(row.kind, facts, row.dimension);
  }
  if (row.kind === 'theirs_missing' && row.dimension === 'D01') {
    const facts = await gatherTheirsMissingFacts(row.tenantId, row.orderId, pointQueryFn);
    return selfHealVerdict(row.kind, facts, row.dimension);
  }
  if (row.kind === 'theirs_missing' && row.dimension === 'D02') {
    const facts = await gatherD02TheirsMissingFacts(row.tenantId, row.withdrawalId, pointQueryFn);
    return selfHealVerdict(row.kind, facts, row.dimension);
  }
  if (row.kind === 'recon_unbalanced' && (row.dimension === 'D22' || row.dimension === 'D23')) {
    // T15 第②段(D-503):读那一通道那一天调节表的当前结论;重算由调节表定时任务做,这里不读链。
    const facts = await gatherReconUnbalancedFacts(row.tenantId, row.dedupeKey);
    return selfHealVerdict(row.kind, facts, row.dimension);
  }
  return selfHealVerdict(row.kind, undefined, row.dimension);
}

const SELF_HEAL_BLOCKED_PREFIX = '自愈受阻:';

/** 自愈巡检取出来的一行(T19b 加了 `firstSeenAt` / `oursSnapshot`:客服代建单的 72 小时截止与建单记录要用)。 */
interface SelfHealRow {
  id: string; tenantId: string; dimension: string; kind: string; dedupeKey: string; orderId: string | null; withdrawalId: string | null;
  theirsSnapshot: unknown; firstSeenAt: Date; oursSnapshot: unknown;
}

/** 客服代建单的重试上下文:本轮时刻(72 小时截止 / 最小间隔按它算)与本轮共用的点查预算。 */
interface SupportClaimHealCtx { now: Date; budget: SupportClaimRetryBudget; queries?: SupportClaimQueries }

/**
 * 受阻笔记的幂等:「每张单只写一次:原因不变就不重复写,原因变了再写一条」(任务卡明文)。
 * 做法:看这张单上**最近一条**带受阻前缀的系统笔记,原文与这次要写的完全一致就跳过。
 * 这是尽力幂等,不是像 `autoClearException` 那样带乐观锁的强幂等——受阻笔记不改任何状态位,
 * 并发窗口内两轮同时判定「受阻」理论上仍可能各写一条(概率极低:两轮扫到同一张单要恰好落在
 * 同一个 10 分钟调度周期内、且 `findFirst` 都在对方 `create` 之前读到旧值),接受这个风险 ——
 * 后果只是一条重复的受阻笔记,不动钱、不改状态,不属于「宁可不愈,不许错愈」要挡的那一类。
 */
async function writeSelfHealBlockedNote(tenantId: string, exceptionId: string, reason: string): Promise<void> {
  const body = `${SELF_HEAL_BLOCKED_PREFIX}${reason}`;
  const last = await prisma.reconExceptionNote.findFirst({
    where: { tenantId, exceptionId, kind: 'system_event', body: { startsWith: SELF_HEAL_BLOCKED_PREFIX } },
    orderBy: { createdAt: 'desc' },
    select: { body: true },
  });
  if (last && last.body === body) return;
  await prisma.reconExceptionNote.create({
    data: { tenantId, exceptionId, authorId: null, kind: 'system_event', body },
  });
}

/**
 * 系统自愈(T37,返修一轮改成游标分页):取状态为待处理/处理中(`OPEN`/`CLAIMED`)、
 * **有真实判据的**细类(`SELF_HEAL_RESOLVER_KINDS`:`awaiting_credit` · `ours_missing`(仅 D01)·
 * `theirs_missing`(仅 D01,T8a 第③段加))的单子,
 * 逐张回查事实 → 纯层判定 → `heal` 就调 `autoClearException`(撞乐观锁冲突就跳过、计入
 * `conflicts`,不抛);`blocked` 就写受阻笔记、不关单;`not_yet` / `no_resolver` 什么都不做。
 * 单张出错不拖垮整轮:记下来、跳过、计数。
 *
 * **为什么取单从「按 `firstSeenAt` 升序取前 `take` 张」改成「`id` 游标分页翻到尽头」**
 * (返修一轮,指挥官指出的缺陷):旧写法下,受阻(`blocked`)/ 还没到账(`not_yet`)的单子
 * **关不掉**,会一直排在最前面——一旦这类单子攒够 `take` 张,后面每一轮读到的都是同一批,
 * 新产生的待到账单永远排不到前面被处理,而且没有任何信号。原先在 `scaleGuard` 里登记的
 * 「处理不完的留到下一轮继续,不是给运营翻的列表」这条理由,在按 `firstSeenAt` 升序 +
 * 硬 `take` 的写法下**不成立**——受阻单不会被"处理完"从队首移走。
 *
 * 现在按 `id` 升序、`id: { gt: 上次页尾 }` 纯值过滤分页(**不用 Prisma 的 `cursor`/`skip`**——
 * 见下方查询处的注释:锚点行若是上一页里刚被自愈掉的那一行,`status` 已经不在 where 的
 * `OPEN`/`CLAIMED` 范围内,Prisma 的 `cursor` 需要锚点行本身先被同一个 where 定位到,
 * 这里改成纯粹的「id 大于某个值」比较,不依赖锚点行当前状态),每页 `pageSize`(默认 500)
 * 张,一直翻到读空为止(该轮所有候选都会被处理一遍,不再有"永远排不到"的单子);**只在**
 * 单轮翻页数撞到硬上限 `MAX_PAGES`(20 页,默认页大小下等于 10,000 张同时候选)时才停止,
 * 并把 `truncated` 置真、`console.warn` 一句带数字的话——这是**信号**,不是把问题吞掉:
 * 现实候选量到这个数量级说明有更大的处理问题(大量单子长期受阻),该被人看见,而不是被
 * 静默截断。`take: pageSize` 是变量(小写驼峰),`scaleGuard` 的 A1 规则本就看不见变量形式的
 * `take`(规则头部「接受的口子②」),不需要登记进它的任何一张表。
 *
 * `pageSize` 可注入(默认 500),给 E2E 用小页测试翻页与截断行为,不用真的造 10,000+ 条数据。
 * `pointQuery` 同理可注入(默认 `defaultPointQuery`,真实点查节点)——`theirs_missing`(D01)
 * 判据要用到点查,而 E2E 环境没有真实链上节点,与 `runD01ForTenantNetwork` 的
 * `opts.pointQuery` 同一个注入口径,不另写一套。
 *
 * `tenantId` 不传 = 全库(巡检调用);传了 = 只处理该租户(E2E 按自己的夹具租户调用,
 * 避免 `betting_test` 共享库上处理到别的会话夹具里的单子)。**`where` 的租户条件写在
 * 查询点上**(内联三元展开,不是拼进另一个变量再引用)——多租户隔离规则「作用域要写在
 * 查询点上,别藏进构造函数里」。
 *
 * **`player_claim_unverified`(T19b 客服代建单)**:先过 `selfHealGateOpen`(只放行去重键带
 * `SUPPORT:claim:` 前缀的 D01 / D05 单,闸没开的一次都不点查),再由
 * `refreshSupportClaimForSelfHeal` 回查事实 —— 那一步会**重新点查链上 / 通道**(只有「核不了」
 * 「还没确认」、距上次点查满 30 分钟、72 小时内),变成 ① 时在它自己的事务里建(或并进)系统
 * 同形态单,本扫描随后按 `convertedTo` 把原单自愈关。每轮点查张数受 `supportClaimRetryBudget`
 * (默认 `SUPPORT_CLAIM_RETRY_BUDGET_PER_ROUND`)约束;`supportClaimQueries` 给 E2E 注入桩。
 */
export async function selfHealOpenExceptions(
  p: {
    now: Date; tenantId?: string; pageSize?: number; pointQuery?: PointQuery;
    /** T19b:客服代建单本轮后台点查的预算(默认 `SUPPORT_CLAIM_RETRY_BUDGET_PER_ROUND`;E2E 传小值测轮转)。 */
    supportClaimRetryBudget?: number;
    /** T19b:客服代建单的点查实现(默认真实只读件;E2E 走真实实现 + 本地桩,不注入)。 */
    supportClaimQueries?: SupportClaimQueries;
  },
): Promise<SelfHealSummary> {
  const result = emptySelfHealSummary();
  const pageSize = p.pageSize ?? DEFAULT_PAGE_SIZE;
  const pointQueryFn = p.pointQuery ?? ((a) => defaultPointQuery(a));
  const claim: SupportClaimHealCtx = {
    now: p.now, budget: { remaining: p.supportClaimRetryBudget ?? SUPPORT_CLAIM_RETRY_BUDGET_PER_ROUND }, queries: p.supportClaimQueries,
  };
  let cursor: string | undefined;
  let page = 0;
  let scanned = 0;
  while (true) {
    page++;
    // **按值过滤(`id: { gt: cursor }`),不用 Prisma 的 `cursor`/`skip`**——本轮循环会
    // **就地改掉刚处理过的那一行的 `status`**(自愈成功 → AUTO_CLEARED),它因此会从
    // `status: { in: [OPEN, CLAIMED] }` 这个 where 条件里掉出去。若用 Prisma 的
    // `cursor: { id }, skip: 1`,游标锚点行本身要先能被同一个 where 命中才能正确定位
    // (实测:锚点行在上一页被自愈掉之后,下一页会直接查空,后面的单子被跳过——这正是
    // 本次返修想修的那类"排不到"缺陷的一个新变种)。改成纯值比较(id 大于上次页尾)后,
    // 分页与「这一行现在还符不符合 where」完全解耦,不会再复现这个问题。
    const rows = await prisma.reconException.findMany({
      where: {
        status: { in: ['OPEN', 'CLAIMED'] },
        kind: { in: [...SELF_HEAL_RESOLVER_KINDS] },
        ...(p.tenantId ? { tenantId: p.tenantId } : {}),
        ...(cursor ? { id: { gt: cursor } } : {}),
      },
      orderBy: { id: 'asc' },
      take: pageSize,
      select: {
        id: true, tenantId: true, dimension: true, kind: true, dedupeKey: true, orderId: true, withdrawalId: true, theirsSnapshot: true,
        firstSeenAt: true, oursSnapshot: true,
      },
    });
    scanned += rows.length;
    for (const row of rows) {
      await processOneSelfHeal(row, result, pointQueryFn, claim);
    }
    if (rows.length < pageSize) break; // 读空了,本轮扫完。
    cursor = rows[rows.length - 1].id;
    if (page >= MAX_PAGES) {
      result.truncated = true;
      console.warn(
        `[recon-self-heal] 撞到分页硬上限(${MAX_PAGES} 页 × ${pageSize}/页)——本轮已扫 ${scanned} 张`
        + `${p.tenantId ? `(租户 ${p.tenantId})` : '(全库)'},候选量可能还没扫完,请人核实是否有大量单子长期受阻。`,
      );
      break;
    }
  }
  return result;
}

async function processOneSelfHeal(
  row: SelfHealRow,
  result: SelfHealSummary,
  pointQueryFn: PointQuery,
  claim: SupportClaimHealCtx,
): Promise<void> {
  try {
    const verdict = await computeSelfHealVerdict(row, pointQueryFn, claim);
    if (verdict.verdict === 'heal') {
      try {
        await autoClearException({ tenantId: row.tenantId, exceptionId: row.id });
        result.healed++;
      } catch (err) {
        if (err instanceof ReconExceptionConflictError) { result.conflicts++; return; }
        throw err;
      }
    } else if (verdict.verdict === 'blocked') {
      await writeSelfHealBlockedNote(row.tenantId, row.id, verdict.reason);
      result.blocked++;
    }
    // not_yet / no_resolver:什么都不做。
  } catch (err) {
    // 单张出错不许拖垮整轮(任务卡明文):记下来、跳过、其余照跑。
    console.error(`[recon-self-heal] 单张单子自愈判定出错,跳过:tenantId=${row.tenantId} exceptionId=${row.id}`, err);
  }
}

/**
 * 挂账满 90 天(§4.6.1)→ 升为严重,进升级通道(升严重之后,「新严重单」那一步照常按「租户 × 维度」合并发信)。
 * T12a 起**每升一张补写时间线 + 审计**(同事务,claim-before-write:条件更新命中才写,重跑 / 并发不重复写)。
 *
 * 满 90 天之后**照常认领,规则与 90 天前完全一样**(PO 定,D-586)—— 这里只升严重、不加任何限制。
 * 巡检调用不传 `onlyTenantIds`(全库,登记在 `crossTenantSweeps.ts`);E2E 按自己的夹具租户传,不碰共享库别的租户。
 */
export async function promoteStaleParkedExceptions(now: Date = new Date(), opts: { onlyTenantIds?: string[] } = {}): Promise<number> {
  const parkedCutoff = new Date(now.getTime() - PARKED_ESCALATE_DAYS * DAY_MS);
  // 读是全库的(登记在 `crossTenantSweeps.ts`);`onlyTenantIds` 在内存里收窄**要写的那几行** —— 只读不写的行不受影响。
  const staleAll = await prisma.reconException.findMany({
    where: { parkedSince: { lte: parkedCutoff }, severity: 'NORMAL', status: { in: ['OPEN', 'CLAIMED'] } },
    select: { id: true, tenantId: true, version: true, parkedSince: true },
  });
  const stale = opts.onlyTenantIds ? staleAll.filter((r) => opts.onlyTenantIds!.includes(r.tenantId)) : staleAll;
  let promoted = 0;
  for (const row of stale) {
    const done = await prisma.$transaction(async (tx) => {
      const upd = await tx.reconException.updateMany({
        where: { id: row.id, tenantId: row.tenantId, version: row.version, severity: 'NORMAL' },
        data: { severity: 'CRITICAL', version: { increment: 1 } },
      });
      if (upd.count === 0) return false;
      const since = row.parkedSince ? row.parkedSince.toISOString() : '';
      await tx.reconExceptionNote.create({
        data: {
          tenantId: row.tenantId, exceptionId: row.id, authorId: null, kind: 'system_event',
          body: `挂账满 ${PARKED_ESCALATE_DAYS} 天(挂账始于 ${since}),已自动升为严重并进入升级通道;仍可照常认领给玩家或确认不追回`,
        },
      });
      await writeAudit({
        tenantId: row.tenantId, actorLabel: '系统', action: 'recon.exception.park_escalated',
        targetType: 'ReconException', targetId: row.id, metadata: { parkedSince: since, days: PARKED_ESCALATE_DAYS }, tx,
      });
      return true;
    });
    if (done) promoted++;
  }
  return promoted;
}

export async function runReconExceptionEscalationSweep(now: Date = new Date()): Promise<ReconEscalationSummary> {
  const summary = emptySummary();

  // 0) 三类存量差错自动补建(T36):排在最前面——新补出来的严重单(SGPay 二次到账 →
  //    ours_missing,严重)要在**同一轮**里走下面 1) 的「新严重单通知」,不等下一轮。
  //    巡检调用不传 tenantId(全库);`backfillStockExceptions` 内部三类各自按 `id` 游标分页。
  summary.stockBackfill = await backfillStockExceptions({ now });

  // 0′) 系统自愈(T37):放在最前面——已经好了的单子不该在同一轮里又被 1)/2)/3) 发升级通知。
  //     巡检调用不传 tenantId(全库);`selfHealOpenExceptions` 内部按 `id` 游标分页翻到尽头,
  //     详见该函数注释。
  const healed = await selfHealOpenExceptions({ now });
  summary.selfHealed = healed.healed;
  summary.selfHealBlocked = healed.blocked;
  summary.selfHealConflicts = healed.conflicts;
  summary.selfHealTruncated = healed.truncated;

  // 0) 挂账满 90 天(§4.6.1)→ 升为严重,进升级通道。打标记的入口是 T12a(`reconExceptions.setExceptionParked`)。
  summary.parkedPromoted = await promoteStaleParkedExceptions(now);

  // 1) 新严重单:按「租户 × 维度」合并成一条(§4.13「即时 · 10 分钟合并」按「≤10 分钟一轮、
  //    一轮一条」实现)。claim-before-send:先条件更新 notifiedAt,抢到的那批才发通知。
  const newSevere = await prisma.reconException.findMany({
    where: { severity: 'CRITICAL', status: { in: ['OPEN', 'CLAIMED'] }, notifiedAt: null },
    select: { id: true, tenantId: true, dimension: true, kind: true, version: true },
  });
  for (const [, rows] of groupBy(newSevere, (r) => `${r.tenantId}::${r.dimension}`)) {
    const claimed: typeof rows = [];
    for (const row of rows) {
      const upd = await prisma.reconException.updateMany({
        where: { id: row.id, tenantId: row.tenantId, version: row.version, notifiedAt: null },
        data: { notifiedAt: now, version: { increment: 1 } },
      });
      if (upd.count > 0) claimed.push(row);
    }
    if (claimed.length === 0) continue;
    const { tenantId, dimension } = claimed[0];
    const holders = await listPermissionHolders(tenantId, 'recon.manage');
    for (const h of holders) {
      await sendToOperator({
        tenantId, operatorId: h.id, senderLabel: '对账差错台',
        title: '新严重差错单', body: `${dimension} 维度新增 ${claimed.length} 张严重差错单,请及时处理。`,
      });
    }
    summary.newSevereGroupsNotified++;
    summary.newSevereExceptionsNotified += claimed.length;
  }

  // 2) 一般单每日汇总(按租户合并一条)。复用 `notifiedAt` 记「上次日汇总时间」——
  //    这一类只作用在 NORMAL 的行上,与上面 CRITICAL 用它记「新严重单已告警」互斥不冲突。
  const dailyCutoff = new Date(now.getTime() - DAY_MS);
  const dueDaily = await prisma.reconException.findMany({
    where: {
      severity: 'NORMAL', status: { in: ['OPEN', 'CLAIMED'] },
      OR: [{ notifiedAt: null }, { notifiedAt: { lt: dailyCutoff } }],
    },
    select: { id: true, tenantId: true, notifiedAt: true, version: true },
  });
  for (const [tenantId, rows] of groupBy(dueDaily, (r) => r.tenantId)) {
    const claimed: typeof rows = [];
    for (const row of rows) {
      const upd = await prisma.reconException.updateMany({
        where: {
          id: row.id, tenantId, version: row.version,
          OR: [{ notifiedAt: null }, { notifiedAt: { lt: dailyCutoff } }],
        },
        data: { notifiedAt: now, version: { increment: 1 } },
      });
      if (upd.count > 0) claimed.push(row);
    }
    if (claimed.length === 0) continue;
    const holders = await listPermissionHolders(tenantId, 'recon.manage');
    for (const h of holders) {
      await sendToOperator({
        tenantId, operatorId: h.id, senderLabel: '对账差错台',
        title: '差错单每日汇总', body: `今日共有 ${claimed.length} 张一般差错单待处理。`,
      });
    }
    summary.dailyNormalTenantsNotified++;
    summary.dailyNormalExceptionsNotified += claimed.length;
  }

  // 3) 超时升级 1(到 `dueAt`)。
  const dueEsc1 = await prisma.reconException.findMany({
    where: { status: { in: ['OPEN', 'CLAIMED'] }, dueAt: { lte: now }, escalationLevel: 0 },
  });
  for (const row of dueEsc1) {
    const upd = await prisma.reconException.updateMany({
      where: { id: row.id, tenantId: row.tenantId, version: row.version, escalationLevel: 0 },
      data: { escalationLevel: 1, version: { increment: 1 } },
    });
    if (upd.count === 0) continue;
    if (row.severity === 'CRITICAL') {
      const holders = await listPermissionHolders(row.tenantId, 'recon.manage');
      for (const h of holders) {
        await sendToOperator({
          tenantId: row.tenantId, operatorId: h.id, senderLabel: '对账差错台',
          title: '差错单超时(升级 1)', body: `${row.dimension} / ${row.kind} 一张严重差错单已超时未处理。`,
        });
      }
    } else {
      const notified = new Set<string>();
      if (row.assigneeId) {
        await sendToOperator({
          tenantId: row.tenantId, operatorId: row.assigneeId, senderLabel: '对账差错台',
          title: '差错单超时(升级 1)', body: `${row.dimension} / ${row.kind} 一张差错单已超时未处理。`,
        });
        notified.add(row.assigneeId);
      }
      const supers = await listTenantSupers(row.tenantId);
      for (const s of supers) {
        if (notified.has(s.id)) continue;
        await sendToOperator({
          tenantId: row.tenantId, operatorId: s.id, senderLabel: '对账差错台',
          title: '差错单超时(升级 1)', body: `${row.dimension} / ${row.kind} 一张差错单已超时未处理。`,
        });
      }
    }
    summary.escalation1Notified++;
  }

  // 4) 超时升级 2(`dueAt` 之后再过 2 倍时限)。中心托管只置位;自托管再提醒租户超管
  //    (部署形态判据复用既有 `isInstanceMode`,不另写)。
  const esc1Rows = await prisma.reconException.findMany({
    where: { status: { in: ['OPEN', 'CLAIMED'] }, escalationLevel: 1 },
  });
  for (const row of esc1Rows) {
    const esc2At = escalation2AtFrom(row.firstSeenAt, {
      severity: row.severity as 'CRITICAL' | 'NORMAL', source: row.source as 'SYSTEM' | 'SUPPORT' | 'MANUAL',
    });
    if (esc2At > now) continue;
    const upd = await prisma.reconException.updateMany({
      where: { id: row.id, tenantId: row.tenantId, version: row.version, escalationLevel: 1 },
      data: { escalationLevel: 2, version: { increment: 1 } },
    });
    if (upd.count === 0) continue;
    summary.escalation2Marked++;
    if (isInstanceMode()) {
      const supers = await listTenantSupers(row.tenantId);
      for (const s of supers) {
        await sendToOperator({
          tenantId: row.tenantId, operatorId: s.id, senderLabel: '对账差错台',
          title: '差错单严重超时(升级 2)', body: `${row.dimension} / ${row.kind} 一张差错单已严重超时,请立即处理。`,
        });
      }
      summary.escalation2Notified++;
    }
  }

  // 5) 待复核单的审批结局同步(兜底):每轮顺带扫「待复核」的单,逐张调 `syncReviewOutcome`
  //    (单张实现只有一份,在 `reconExceptions.ts`;驳回当场由审批内核经 `onRejected` 调同一个函数,这里补
  //    撤回 / 过期 / 执行失败,以及驳回那一下没赶上的 —— 进程崩溃等)。
  const pendingReview = await prisma.reconException.findMany({
    where: { status: 'PENDING_REVIEW', reviewApprovalId: { not: null } },
    select: { id: true, tenantId: true },
  });
  for (const row of pendingReview) {
    if (await syncReviewOutcome(row.tenantId, row.id)) summary.reviewReturnedToProcessing++;
  }

  return summary;
}
