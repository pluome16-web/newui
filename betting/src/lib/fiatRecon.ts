import 'server-only';
import { Prisma, type Tenant, type DepositOrder, type ReconRunTrigger } from '@prisma/client';
import { prisma } from './prisma';
import { DomainError } from './domainError';
import { recordObservation, recordRun } from './reconEvidence';
import { openOrRecur, ReconExceptionConflictError, type OpenOrRecurInput } from './reconExceptions';
import { reconExceptionKind } from './reconExceptionSpec';
import { listPermissionHolders } from './permissionHolders';
import { sendToOperator } from './notifications';
import { fireAlert } from './opsAlert';
import type { OpsAlert } from './opsAlertSpec';
import { failureNoter, failureSummary, type SweepFailures } from './sweepFailures';
import {
  fiatAdapterOf, FIAT_CHANNEL_ADAPTERS,
  type FiatChannelAdapter, type FiatChannelQuery, type OurFiatOrderRow, type RawChannelQuery, type TheirFactResult,
} from './fiatChannelAdapter';
import { SGPAY_FIAT_QUERY } from './fiatAdapters/sgpayQuery';
import {
  FIAT_RECON_QUERY_BUDGET_PER_ROUND, FIAT_RECON_MAX_CONSECUTIVE_FAILURES, fiatRoundWithinTimeLimit,
  judgeFiatOrder, providerNoCollisions, dueRecheckWindows, fiatWindowBounds, pickQueryBatch, roundRotation,
  coveragePercent, d05RecheckDedupeKey, d05RunDimension, fiatObservationDimension, fiatObservationFactKey,
  fiatObservationFactKeyPrefix, type FiatRecheckTrigger, type FiatJudgeOutcome, type FiatReconKind,
  fiatForceRequery, type FiatReconRoundTrigger,
} from './fiatReconSpec';
// D20 账本闭合:与加密充值 D01 **共用同一个函数**(`deposit:credit:<orderId>` 那一种键是法币全部入账
// 路径的唯一格式,见 `verify/t10a/路径表.md`;加密那条 `deposit:chain:` 键对法币单永远查不到,不影响判定)。
// 熔断纯层也共用 —— 维度前缀不同,门槛与判定口径一致(PRD §3.9)。
import { ledgerLinkCheckForOrder } from './cryptoRecon';
import { RUN_TRIGGER_LABEL } from './reconRunsViewSpec';
import {
  CIRCUIT_BREAKER_THRESHOLD, circuitBreakerVerdict, roundTallyUnderBreaker, d20DedupeKeyForOrder, type RoundTally,
} from './cryptoReconSpec';
import type { FiatRecheckHealFacts } from './reconExceptionSelfHealSpec';
import { fiatRecheckReady, fiatFeeReconReady } from './reconChannelCapability';
// D21 费率核对(T10d):挂在 D05 同一轮,判定纯层只认通用字段(子通道 / 合同价快照由适配器翻好)。
import { judgeContractFee, d05JudgedFeeMismatch, d21DedupeKey, d21RunDimension } from './fiatFeeSpec';
import type { FiatChannelFact } from './fiatChannelAdapter';

/**
 * **法币逐笔复核(D05)与法币三方闭合(D20)· IO 层**(T10a,战役「对账优化」)。`server-only`。
 *
 * 每张窗口内**进入终态**的法币单(已入账 / 失败 / 过期未付)在 T+1、T+7 各向通道查一次(月末对上月
 * 最后 7 天还没过 T+7 的窗口补跑一次),比状态 · 实付 · 手续费 · 单号;已入账单再核一次凭证(D20)。
 * 判定只调纯层 `fiatReconSpec.ts`,通道专有的翻译只在适配器里(`fiatChannelAdapter.ts` 登记表)。
 *
 * ── 边界 ───────────────────────────────────────────────────────────────────
 * · **不入账、不改订单、不改余额**:只写 `ReconObservation`(查单存证)· `ReconRun`(每轮结论)·
 *   `ReconException`(经 `openOrRecur`)· `ReconCircuitBreak`;`test/reconExceptionImportGuard.test.ts`
 *   钉着本文件的 import 闭包不许到达记账执行层。
 * · **限频**:查单与到账兜底轮询共用请求层按商户号的间隔闸(≥2 秒),复核以低优先级排队,轮询先走;
 *   每轮查单有预算({@link FIAT_RECON_QUERY_BUDGET_PER_ROUND}),用完即停,没查的计核不了并写明覆盖率。
 * · **不重复查**:本 trigger 已经有查单存证的单直接用存证判定,不再发请求 —— 预算只花在还没查过的单上,
 *   下一轮自然从还没查的接着查。查询失败 / 对方拒绝的不留存证,下一轮重试。
 */

/** 通道没接入对账 / 维度拼法不对这类接线错误(不是业务拒绝;继承 `DomainError` 只为不撞裸抛错基线锁)。 */
export class FiatReconError extends DomainError {}

/** 已登记的查单实现(IO 那一半)。与 `FIAT_CHANNEL_ADAPTERS`(翻译那一半)一一对应,守卫钉着。 */
export const FIAT_CHANNEL_QUERIES: readonly FiatChannelQuery[] = [SGPAY_FIAT_QUERY];

function queryOf(channel: string): FiatChannelQuery | null {
  return FIAT_CHANNEL_QUERIES.find((q) => q.channel === channel) ?? null;
}

/** 一整轮(一次 sweep)共用的查单预算与真实起点。E2E 可以传更小的预算。 */
export interface FiatQueryBudget {
  remaining: number;
  /**
   * 这一轮的**真实**起点(`Date.now()`,毫秒)。时限只按真实耗时判({@link fiatRoundWithinTimeLimit}),
   * 与调用方注入的业务时刻 `now` 无关 —— `now` 可以是过去(E2E / 回补),拿它起算会让整轮静默不查单(X7)。
   */
  realStartedAtMs: number;
  /** 每个 (租户, 通道) 连续失败次数(见 `FIAT_RECON_MAX_CONSECUTIVE_FAILURES`)。 */
  consecutiveFailures: Map<string, number>;
  /** 本轮真正发出去的查单(按单 id),E2E 用它断言轮转。 */
  queriedOrderIds: string[];
}

/** 新开一轮的预算。时钟 = 真实墙钟(只管「这一轮跑了多久」);不收业务时刻 `now`,免得再被拿去起算截止。 */
export function newFiatQueryBudget(budget = FIAT_RECON_QUERY_BUDGET_PER_ROUND): FiatQueryBudget {
  return { remaining: budget, realStartedAtMs: Date.now(), consecutiveFailures: new Map(), queriedOrderIds: [] };
}

export interface FiatReconRunResult {
  status: 'complete' | 'partial' | 'circuit_broken';
  tally: RoundTally;
  builtExceptions: number;
  /** 本窗口本 trigger 还没有查单存证的单数(> 0 = 下一轮还要接着查)。 */
  pendingQueries: number;
  coveragePercent: number;
  unresolvableReason: string | null;
  /** 同一轮里的 D21 费率核对(T10d)。与上面 D05 的结论各自独立(各有 `ReconRun` 行与熔断记录)。 */
  d21: D21SegmentResult;
}

export interface D21SegmentResult {
  /** `not_ready` = 这个通道的能力声明里费率核对没标已实现,本轮不跑 D21 段(不落结论行)。 */
  status: 'complete' | 'circuit_broken' | 'not_ready';
  tally: RoundTally;
  builtExceptions: number;
  /** 本轮 D05 已判手续费不符而跳过的单数(不计入应核)。 */
  skippedForD05: number;
  unresolvableReason: string | null;
}

type OrderRow = Pick<DepositOrder, 'id' | 'channel' | 'status' | 'externalId' | 'requestedAmount' | 'requestedCurrency' | 'metadata' | 'creditedUsdCents'>;

const ORDER_SELECT = {
  id: true, channel: true, status: true, externalId: true, requestedAmount: true, requestedCurrency: true, metadata: true, creditedUsdCents: true,
} as const;

/**
 * 窗口内**进入终态**的本通道法币单:已入账看 `creditedAt`、过期看 `expiresAt`、失败看 `updatedAt`
 * (失败没有专门的时间列;失败后订单行不再被轮询 / 回调改写,`updatedAt` 就是落定那一刻)。
 * 窗口按通道日切(适配器),不按租户时区。
 */
async function windowOrders(tenantId: string, adapter: FiatChannelAdapter, windowDate: string): Promise<OrderRow[]> {
  const { start, end } = fiatWindowBounds(windowDate, adapter.dayCutOffsetMin);
  const range = { gte: start, lt: end };
  return prisma.depositOrder.findMany({
    where: {
      tenantId, method: 'FIAT', channel: adapter.channel,
      OR: [
        { status: 'CREDITED', creditedAt: range },
        { status: 'EXPIRED', expiresAt: range },
        { status: 'FAILED', updatedAt: range },
      ],
    },
    orderBy: { id: 'asc' },
    select: ORDER_SELECT,
  });
}

/** 这批单在本 trigger 下已有的查单存证(同一事实键多行时取最新一行)。 */
async function storedEvidence(tenantId: string, channel: string, orderIds: readonly string[], trigger: string): Promise<Map<string, unknown>> {
  if (orderIds.length === 0) return new Map();
  const keys = orderIds.map((id) => fiatObservationFactKey(id, trigger));
  const rows = await prisma.reconObservation.findMany({
    where: { tenantId, dimension: fiatObservationDimension(channel), factKey: { in: keys } },
    orderBy: { observedAt: 'asc' },
    select: { factKey: true, raw: true },
  });
  const byKey = new Map<string, unknown>();
  for (const r of rows) byKey.set(r.factKey, r.raw); // 升序遍历,后写的覆盖前面的 = 最新
  const out = new Map<string, unknown>();
  for (const id of orderIds) {
    const raw = byKey.get(fiatObservationFactKey(id, trigger));
    if (raw !== undefined) out.set(id, raw);
  }
  return out;
}

/**
 * 已入账单的凭证来源金额(`JournalEntry.metadata.sourceAmount`),给适配器在通道侧没留实付时兜底。
 * D06 余额粗核(`fiatBalanceRecon.ts`)共用这一份(T10c),不另写。
 */
export async function journalSourceAmounts(tenantId: string, orderIds: readonly string[]): Promise<Map<string, string>> {
  if (orderIds.length === 0) return new Map();
  const rows = await prisma.journalEntry.findMany({
    where: { tenantId, idempotencyKey: { in: orderIds.map((id) => `deposit:credit:${id}`) } },
    select: { idempotencyKey: true, metadata: true },
  });
  const out = new Map<string, string>();
  for (const r of rows) {
    const meta = (r.metadata ?? {}) as Record<string, unknown>;
    const amt = meta.sourceAmount;
    if (r.idempotencyKey && typeof amt === 'string') out.set(r.idempotencyKey.slice('deposit:credit:'.length), amt);
  }
  return out;
}

function toOurRow(o: OrderRow): OurFiatOrderRow {
  return {
    id: o.id, channel: o.channel, status: o.status, externalId: o.externalId,
    requestedAmount: o.requestedAmount, requestedCurrency: o.requestedCurrency, metadata: o.metadata,
  };
}

/** 存证读回来(整包响应)→ 交给适配器翻译。 */
function storedToRaw(stored: unknown): RawChannelQuery {
  return { response: stored as { code: number; message: string; data?: Record<string, unknown> } };
}

/** 一次查单结果要不要落存证:能翻成事实的、或状态认不出(原文必须留下)的落;请求没发成 / 被拒的不落,下一轮重试。 */
function shouldStore(raw: RawChannelQuery, t: TheirFactResult): boolean {
  if ('transportError' in raw) return false;
  return t.ok || t.rawStatus !== undefined;
}

function big(v: bigint | null): string | null {
  return v === null ? null : v.toString();
}

async function fireD05CircuitBreakAlerts(
  tenant: Tenant, channel: string, windowDate: string, trigger: string, candidateCount: number, opsAlertFn: (a: OpsAlert) => Promise<unknown>,
): Promise<void> {
  const holders = await listPermissionHolders(tenant.id, 'recon.manage');
  for (const h of holders) {
    await sendToOperator({
      tenantId: tenant.id, operatorId: h.id, senderLabel: '对账差错台',
      title: '批量熔断:法币逐笔复核暂停建单',
      body: `${channel} ${windowDate}(${trigger})这一轮准备新建 ${candidateCount} 张差错单,超过 ${CIRCUIT_BREAKER_THRESHOLD} 张的门槛,已暂停建单,请在差错台顶部横幅处理。`,
    });
  }
  await opsAlertFn({
    key: `fiat-recon-d05-breaker:${tenant.id}:${channel}:${windowDate}:${trigger}`,
    severity: 'critical',
    title: '法币逐笔复核批量熔断',
    detail: `租户 ${tenant.id} · ${channel} · 窗口 ${windowDate} · ${trigger} · 候选 ${candidateCount} 张,已暂停建单,去差错台处理。`,
  });
}

interface Candidate {
  kind: FiatReconKind | 'ledger_link_missing' | 'fee_diff';
  dedupeKey: string;
  input: Omit<OpenOrRecurInput, 'tenantId' | 'source' | 'dimension' | 'kind' | 'dedupeKey' | 'actor' | 'actorLabel'>;
}

// 轮次中文(「T+7 复核发现」那一句)读通用层 `RUN_TRIGGER_LABEL` —— 页面的「轮次」列是同一个对象(D-561,T9a 收掉手抄)。

async function fireD21CircuitBreakAlerts(
  tenant: Tenant, channel: string, windowDate: string, trigger: string, candidateCount: number, opsAlertFn: (a: OpsAlert) => Promise<unknown>,
): Promise<void> {
  const holders = await listPermissionHolders(tenant.id, 'recon.manage');
  for (const h of holders) {
    await sendToOperator({
      tenantId: tenant.id, operatorId: h.id, senderLabel: '对账差错台',
      title: '批量熔断:法币费率核对暂停建单',
      body: `${channel} ${windowDate}(${trigger})这一轮费率核对准备新建 ${candidateCount} 张差错单,超过 ${CIRCUIT_BREAKER_THRESHOLD} 张的门槛,已暂停建单。整批不符多半是合同费率配错了,请先核对资金托管页的合同费率,再在差错台顶部横幅处理。`,
    });
  }
  await opsAlertFn({
    key: `fiat-recon-d21-breaker:${tenant.id}:${channel}:${windowDate}:${trigger}`,
    severity: 'critical',
    title: '法币费率核对批量熔断',
    detail: `租户 ${tenant.id} · ${channel} · 窗口 ${windowDate} · ${trigger} · 候选 ${candidateCount} 张,已暂停建单,先核合同费率再去差错台处理。`,
  });
}

/**
 * **D21 费率核对 · 挂在 D05 同一轮**(T10d,D-538 第5条;照 D20 就地追加的先例)。
 *
 * 用的是这一轮 D05 已经拿到的东西 —— 我方事实(含下单时的合同价快照)、本轮对方查单结果、D05 对每张单的判定 ——
 * **不额外查单、不新开定时任务**,复核时点天然与 D05 相同。**不依赖 D05 的判定走向**(D05 实付不一致提前返回
 * 的单,这里照样按自己的逻辑判),只读一件事:本轮 D05 是不是已判这张单「手续费不符」(是就跳过,一张单不出两张单)。
 * 结论单独落 `ReconRun`(维度 `D21:<通道>`),熔断与 D05 各记各的(门槛同 D01,维度前缀不同)。
 */
async function runD21Segment(args: {
  tenant: Tenant; channel: string; windowDate: string; trigger: FiatReconRoundTrigger; startedAt: Date;
  orders: readonly OrderRow[]; oursFacts: ReadonlyMap<string, FiatChannelFact>;
  theirs: ReadonlyMap<string, TheirFactResult>; d05Verdicts: ReadonlyMap<string, FiatJudgeOutcome>;
  opsAlertFn: (a: OpsAlert) => Promise<unknown>;
}): Promise<D21SegmentResult> {
  const { tenant, channel, windowDate, trigger } = args;
  const dimension = d21RunDimension(channel);
  let consistent = 0, mismatch = 0, unresolvable = 0, expected = 0, skippedForD05 = 0;
  const reasons: string[] = [];
  const candidates: Candidate[] = [];
  for (const o of args.orders) {
    const ours = args.oursFacts.get(o.id)!;
    const v = judgeContractFee({ ours, theirs: args.theirs.get(o.id), d05FeeMismatch: d05JudgedFeeMismatch(args.d05Verdicts.get(o.id)) });
    if (v.outcome === 'not_applicable') continue;
    if (v.outcome === 'skipped') { skippedForD05++; continue; }
    expected++;
    if (v.outcome === 'consistent') { consistent++; continue; }
    if (v.outcome === 'unresolvable') { unresolvable++; reasons.push(v.reason); continue; }
    mismatch++;
    const terms = ours.contractFee!;
    candidates.push({
      kind: 'fee_diff', dedupeKey: d21DedupeKey(o.id),
      input: {
        orderId: o.id,
        oursSnapshot: {
          orderStatus: o.status, subChannel: ours.subChannel ?? null, chargedFeeMinor: big(v.chargedMinor), feeSource: v.source,
          paidMinor: big(v.paidMinor), currency: ours.currency,
        },
        theirsSnapshot: {
          contractFeeMinor: big(v.contractMinor), rateBps: terms.rateBps.toString(), fixedMinor: terms.fixedMinor.toString(),
          detail: v.detail, detectedBy: trigger, detectedByLabel: RUN_TRIGGER_LABEL[trigger],
        },
        diffMinor: v.diffMinor, diffUnit: ours.currency,
        windowDay: windowDate,
      },
    });
  }

  const existingKeysRows = candidates.length
    ? await prisma.reconException.findMany({ where: { tenantId: tenant.id, dedupeKey: { in: candidates.map((c) => c.dedupeKey) } }, select: { dedupeKey: true } })
    : [];
  const existingKeys = new Set(existingKeysRows.map((r) => r.dedupeKey));
  const candidateCount = candidates.filter((c) => !existingKeys.has(c.dedupeKey)).length;
  const latestBreak = await prisma.reconCircuitBreak.findFirst({
    where: { tenantId: tenant.id, dimension, windowDate, trigger }, orderBy: { createdAt: 'desc' },
  });
  const breaker = circuitBreakerVerdict({
    newExceptionCandidateCount: candidateCount, threshold: CIRCUIT_BREAKER_THRESHOLD,
    hasOpenBreak: latestBreak?.status === 'OPEN', releasedForThisWindow: latestBreak?.status === 'RELEASED',
  });
  const normalTally: RoundTally = {
    consistentCount: consistent, mismatchCount: mismatch, unresolvableCount: unresolvable, pendingCount: 0,
    expectedCount: expected, scannedCount: expected,
  };
  const { tally, unresolvableReason: breakerReason } = roundTallyUnderBreaker(normalTally, breaker, candidateCount);
  const unresolvableReason = breakerReason ?? (unresolvable > 0 ? [...new Set(reasons)].slice(0, 3).join(';') : null);
  const finish = async (status: D21SegmentResult['status'], built: number): Promise<D21SegmentResult> => {
    await recordRun({
      tenantId: tenant.id, dimension, windowDate, trigger: trigger as ReconRunTrigger, sourceKind: 'THIRD_PARTY',
      consistentCount: tally.consistentCount, mismatchCount: tally.mismatchCount,
      unresolvableCount: tally.unresolvableCount, pendingCount: tally.pendingCount,
      expectedCount: tally.expectedCount, scannedCount: tally.scannedCount,
      unresolvableReason, startedAt: args.startedAt, finishedAt: new Date(),
    });
    return { status, tally, builtExceptions: built, skippedForD05, unresolvableReason };
  };

  if (breaker.breaker) {
    if (breaker.isNewBreach) {
      await prisma.reconCircuitBreak.create({
        data: { tenantId: tenant.id, dimension, windowDate, trigger: trigger as ReconRunTrigger, candidateCount, threshold: CIRCUIT_BREAKER_THRESHOLD, status: 'OPEN' },
      });
      await fireD21CircuitBreakAlerts(tenant, channel, windowDate, trigger, candidateCount, args.opsAlertFn);
    }
    console.log(`fiat-recon-d21:${tenant.id}:${channel}:${windowDate}:${trigger} 熔断`);
    return finish('circuit_broken', 0);
  }

  let built = 0;
  for (const c of candidates) {
    try {
      const res = await openOrRecur({
        tenantId: tenant.id, source: 'SYSTEM', dimension: 'D21', kind: reconExceptionKind('fee_diff'), dedupeKey: c.dedupeKey,
        actor: null, actorLabel: `系统(D21 法币费率核对 · ${RUN_TRIGGER_LABEL[trigger]}发现)`,
        ...c.input,
      } as OpenOrRecurInput);
      if (res.created) built++;
    } catch (err) {
      // 乐观锁冲突 = 另一轮正同时复现同一张单;唯一约束冲突 = 另一轮同时**首次**建同一张单、先提交了 ——
      // 先按 (租户, 去重键) 查到那一张再跳过,查不到就原样抛(不是「撞了就当成功」,与 D06 同一口径)。
      const raced = err instanceof ReconExceptionConflictError
        || (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
          && !!(await prisma.reconException.findUnique({
            where: { tenantId_dedupeKey: { tenantId: tenant.id, dedupeKey: c.dedupeKey } }, select: { id: true },
          })));
      if (!raced) throw err;
    }
  }
  console.log(`fiat-recon-d21:${tenant.id}:${channel}:${windowDate}:${trigger} 一致 ${consistent} · 不符 ${mismatch}(新建 ${built})· 核不了 ${unresolvable} · D05 已判手续费不符跳过 ${skippedForD05}`);
  return finish('complete', built);
}

/**
 * 对一个 (租户, 通道, 窗口, trigger) 跑一轮复核。`forceRequery`(熔断「重跑」用)= 不复用本 trigger 的
 * 存证,预算内全部重新查一遍(怀疑对方这次给的数据本身有问题)。
 * T9c:`trigger` 也可以是历史回补 `BACKFILL` —— 回补**一律重新查单**(`fiatForceRequery`,不看 `forceRequery`),
 * 结论行 / 存证 / 熔断记录都按 `BACKFILL` 记,新建单标「历史回补发现」(读 `RUN_TRIGGER_LABEL`)。
 * 调用方:`runFiatReconSweep`(到期复核)· `reconCircuitBreakActions.ts`(D05 / D21 熔断的放行 / 重跑,按原轮次)·
 * 回补执行器(T9c 第②段)。
 */
export async function runD05ForTenantChannel(
  tenant: Tenant, channel: string, windowDate: string, trigger: FiatReconRoundTrigger,
  opts: { now?: Date; budget?: FiatQueryBudget; forceRequery?: boolean; opsAlertFn?: (a: OpsAlert) => Promise<unknown> } = {},
): Promise<FiatReconRunResult> {
  const adapter = fiatAdapterOf(channel);
  const query = queryOf(channel);
  if (!adapter || !query) throw new FiatReconError(`法币通道「${channel}」没有接入对账适配器`);
  const startedAt = opts.now ?? new Date();
  const budget = opts.budget ?? newFiatQueryBudget();
  const opsAlertFn = opts.opsAlertFn ?? fireAlert;
  const dimension = d05RunDimension(channel);
  const failKey = `${tenant.id}:${channel}`;

  const orders = await windowOrders(tenant.id, adapter, windowDate);
  const orderIds = orders.map((o) => o.id);
  const stored = fiatForceRequery(trigger, opts.forceRequery) ? new Map<string, unknown>() : await storedEvidence(tenant.id, channel, orderIds, trigger);
  const creditedIds = orders.filter((o) => o.status === 'CREDITED').map((o) => o.id);
  const sourceAmounts = await journalSourceAmounts(tenant.id, creditedIds);

  // ── 查单:没有存证的才查,按预算 + 轮转挑一批 ──────────────────────────────────
  const theirs = new Map<string, TheirFactResult>();
  const orderById = new Map(orders.map((o) => [o.id, o]));
  for (const [id, raw] of stored) {
    theirs.set(id, adapter.theirFact(storedToRaw(raw), adapter.queryKey(toOurRow(orderById.get(id)!))));
  }
  const needQuery = orders.filter((o) => !stored.has(o.id));
  const { picked } = pickQueryBatch(needQuery, budget.remaining, roundRotation(startedAt));
  const notQueriedReason = new Map<string, string>();
  for (const o of needQuery) notQueriedReason.set(o.id, '本轮查单预算用尽,下一轮接着查');
  for (const o of picked) {
    if (budget.remaining <= 0) break;
    // 两个时钟各管各的:`startedAt`(业务时刻,可注入、可以是过去)管轮转起点与结论行的开始时刻,不参与超时;
    // 是否超时只看真实耗时(`budget.realStartedAtMs` 到此刻的 `Date.now()`)。
    if (!fiatRoundWithinTimeLimit(budget.realStartedAtMs, Date.now())) { notQueriedReason.set(o.id, '本轮复核到达时间上限,下一轮接着查'); continue; }
    if ((budget.consecutiveFailures.get(failKey) ?? 0) >= FIAT_RECON_MAX_CONSECUTIVE_FAILURES) {
      notQueriedReason.set(o.id, `对方查单连续失败 ${FIAT_RECON_MAX_CONSECUTIVE_FAILURES} 次,本轮停查该通道`);
      continue;
    }
    budget.remaining -= 1;
    budget.queriedOrderIds.push(o.id);
    notQueriedReason.delete(o.id);
    const key = adapter.queryKey(toOurRow(o));
    const raw = await query.query(tenant, key);
    const t = adapter.theirFact(raw, key);
    theirs.set(o.id, t);
    const failed = 'transportError' in raw || (!t.ok && t.rawStatus === undefined);
    budget.consecutiveFailures.set(failKey, failed ? (budget.consecutiveFailures.get(failKey) ?? 0) + 1 : 0);
    if ('response' in raw && shouldStore(raw, t)) {
      await recordObservation({
        tenantId: tenant.id, dimension: fiatObservationDimension(channel), windowDate, sourceKind: 'THIRD_PARTY',
        factKey: fiatObservationFactKey(o.id, trigger), raw: adapter.evidenceOf(raw.response),
      });
    }
  }

  // ── 判定 ─────────────────────────────────────────────────────────────────────
  const oursFacts = new Map(orders.map((o) => [o.id, adapter.ourFact(toOurRow(o), { fallbackPaid: sourceAmounts.get(o.id) ?? null })]));
  const collisions = providerNoCollisions(orders.map((o) => {
    const t = theirs.get(o.id);
    return { orderId: o.id, providerNos: [oursFacts.get(o.id)!.providerNo, t && t.ok ? t.fact.providerNo : null] };
  }));

  let consistent = 0, mismatch = 0, unresolvable = 0, pending = 0, expected = 0, notQueried = 0;
  const reasons: string[] = [];
  const candidates: Candidate[] = [];
  /** 本轮 D05 对每张单的判定(D21 只读「是不是已判手续费不符」这一件事)。 */
  const d05Verdicts = new Map<string, FiatJudgeOutcome>();

  for (const o of orders) {
    expected++;
    const t = theirs.get(o.id);
    if (!t) { unresolvable++; notQueried++; reasons.push(notQueriedReason.get(o.id) ?? '本轮没有查单'); continue; }
    const ours = oursFacts.get(o.id)!;
    const v: FiatJudgeOutcome = judgeFiatOrder(ours, t, { providerNoCollision: collisions.has(o.id) });
    d05Verdicts.set(o.id, v);
    if (v.outcome === 'consistent') { consistent++; continue; }
    if (v.outcome === 'pending') { pending++; continue; }
    if (v.outcome === 'unresolvable') { unresolvable++; reasons.push(v.reason); continue; }
    mismatch++;
    candidates.push({
      kind: v.kind, dedupeKey: d05RecheckDedupeKey(v.kind, o.id),
      input: {
        orderId: o.id,
        oursSnapshot: { orderStatus: o.status, status: ours.status, providerNo: ours.providerNo, paidMinor: big(ours.paidMinor), feeMinor: big(ours.feeMinor), currency: ours.currency },
        theirsSnapshot: {
          ...(t.ok ? { status: t.fact.status, providerNo: t.fact.providerNo, paidMinor: big(t.fact.paidMinor), feeMinor: big(t.fact.feeMinor), currency: t.fact.currency } : {}),
          field: v.field, detail: v.detail, detectedBy: trigger, detectedByLabel: RUN_TRIGGER_LABEL[trigger],
        },
        ...(v.diffMinor !== undefined ? { diffMinor: v.diffMinor, diffUnit: ours.currency } : {}),
        windowDay: windowDate,
      },
    });
  }

  // ── D20:已入账的法币单必须有且只有一条金额相等的入账凭证 ─────────────────────────
  for (const o of orders) {
    if (o.status !== 'CREDITED') continue;
    expected++;
    const check = await ledgerLinkCheckForOrder(tenant.id, o);
    if (check.verdict.outcome === 'consistent') { consistent++; continue; }
    mismatch++;
    candidates.push({
      kind: 'ledger_link_missing', dedupeKey: d20DedupeKeyForOrder(o.id),
      input: {
        orderId: o.id, oursSnapshot: { creditedUsdCents: o.creditedUsdCents.toString() },
        theirsSnapshot: {
          matchedEntryCount: check.matchedEntryCount, journalAmountUsdCents: check.journalAmountUsdCents?.toString() ?? null,
          idempotencyKeysTried: check.idempotencyKeys, reason: check.verdict.reason, detectedBy: trigger,
        },
        windowDay: windowDate,
      },
    });
  }

  // ── D21:费率核对(T10d)—— 同一轮、同一批事实,另起一段,各记各的结论与熔断 ──────────────
  const d21: D21SegmentResult = fiatFeeReconReady(channel)
    ? await runD21Segment({ tenant, channel, windowDate, trigger, startedAt, orders, oursFacts, theirs, d05Verdicts, opsAlertFn })
    : {
        status: 'not_ready', builtExceptions: 0, skippedForD05: 0, unresolvableReason: null,
        tally: { consistentCount: 0, mismatchCount: 0, unresolvableCount: 0, pendingCount: 0, expectedCount: 0, scannedCount: 0 },
      };

  const scanned = expected - notQueried;
  const coverage = coveragePercent(scanned, expected);
  const pendingQueries = orders.filter((o) => {
    const t = theirs.get(o.id);
    return !t || (!t.ok && t.rawStatus === undefined);
  }).length;

  // ── 批量熔断(与 D01 同一套纯层,按 trigger 分记录)────────────────────────────
  const existingKeysRows = candidates.length
    ? await prisma.reconException.findMany({ where: { tenantId: tenant.id, dedupeKey: { in: candidates.map((c) => c.dedupeKey) } }, select: { dedupeKey: true } })
    : [];
  const existingKeys = new Set(existingKeysRows.map((r) => r.dedupeKey));
  const candidateCount = candidates.filter((c) => !existingKeys.has(c.dedupeKey)).length;
  const latestBreak = await prisma.reconCircuitBreak.findFirst({
    where: { tenantId: tenant.id, dimension, windowDate, trigger }, orderBy: { createdAt: 'desc' },
  });
  const breaker = circuitBreakerVerdict({
    newExceptionCandidateCount: candidateCount, threshold: CIRCUIT_BREAKER_THRESHOLD,
    hasOpenBreak: latestBreak?.status === 'OPEN', releasedForThisWindow: latestBreak?.status === 'RELEASED',
  });
  const normalTally: RoundTally = {
    consistentCount: consistent, mismatchCount: mismatch, unresolvableCount: unresolvable, pendingCount: pending,
    expectedCount: expected, scannedCount: scanned,
  };
  const { tally, unresolvableReason: breakerReason } = roundTallyUnderBreaker(normalTally, breaker, candidateCount);

  const coverageNote = notQueried > 0 ? `覆盖 ${coverage}%(${notQueried} 张本轮没查到,下一轮接着查)` : null;
  const firstReasons = [...new Set(reasons)].slice(0, 3).join(';');
  const unresolvableReason = breakerReason
    ?? (unresolvable > 0 ? [coverageNote, firstReasons].filter(Boolean).join(' · ') : null);

  const finish = async (status: FiatReconRunResult['status'], built: number): Promise<FiatReconRunResult> => {
    await recordRun({
      tenantId: tenant.id, dimension, windowDate, trigger: trigger as ReconRunTrigger, sourceKind: 'THIRD_PARTY',
      consistentCount: tally.consistentCount, mismatchCount: tally.mismatchCount,
      unresolvableCount: tally.unresolvableCount, pendingCount: tally.pendingCount,
      expectedCount: tally.expectedCount, scannedCount: tally.scannedCount,
      unresolvableReason, startedAt, finishedAt: new Date(),
    });
    return { status, tally, builtExceptions: built, pendingQueries, coveragePercent: coverage, unresolvableReason, d21 };
  };

  if (breaker.breaker) {
    if (breaker.isNewBreach) {
      await prisma.reconCircuitBreak.create({
        data: { tenantId: tenant.id, dimension, windowDate, trigger: trigger as ReconRunTrigger, candidateCount, threshold: CIRCUIT_BREAKER_THRESHOLD, status: 'OPEN' },
      });
      await fireD05CircuitBreakAlerts(tenant, channel, windowDate, trigger, candidateCount, opsAlertFn);
    }
    console.log(`fiat-recon-d05:${tenant.id}:${channel}:${windowDate}:${trigger} 熔断`);
    return finish('circuit_broken', 0);
  }

  let built = 0;
  for (const c of candidates) {
    const dim = c.kind === 'ledger_link_missing' ? 'D20' : 'D05';
    try {
      const res = await openOrRecur({
        tenantId: tenant.id, source: 'SYSTEM', dimension: dim, kind: reconExceptionKind(c.kind), dedupeKey: c.dedupeKey,
        actor: null, actorLabel: dim === 'D20' ? '系统(D20 账本闭合核对 · 法币)' : `系统(D05 法币逐笔复核 · ${RUN_TRIGGER_LABEL[trigger]}发现)`,
        ...c.input,
      } as OpenOrRecurInput);
      if (res.created) built++;
    } catch (err) {
      // 乐观锁冲突 = 另一轮(或运营)正同时处理这张单的复现 —— 那一方已经记上了,本身不是失败,
      // 跳过即可(与 `ledgerAuditExceptions.ts` 同一口径)。其余错误原样抛,整窗口记失败、下一轮重跑。
      if (err instanceof ReconExceptionConflictError) continue;
      throw err;
    }
  }
  console.log(`fiat-recon-d05:${tenant.id}:${channel}:${windowDate}:${trigger} 一致 ${consistent} · 不一致 ${mismatch}(新建 ${built})· 核不了 ${unresolvable} · 覆盖 ${coverage}%`);
  return finish(pendingQueries > 0 ? 'partial' : 'complete', built);
}

// ── 调度本体 ─────────────────────────────────────────────────────────────────────

/**
 * 某个 (租户, 通道, 窗口, trigger) 是不是已经复核完:有这个 trigger 的结论行,且窗口里每张单都已有
 * 本 trigger 的查单存证(查询失败 / 预算用尽而没存证的单还要接着查,不算完)。
 * 幂等键 = (租户, `D05:<通道>`, 窗口, trigger)(任务卡 §1 第3条)。
 */
export async function isD05WindowSettled(tenantId: string, adapter: FiatChannelAdapter, windowDate: string, trigger: FiatRecheckTrigger): Promise<boolean> {
  const run = await prisma.reconRun.findFirst({
    where: { tenantId, dimension: d05RunDimension(adapter.channel), windowDate, trigger: trigger as ReconRunTrigger },
    select: { id: true },
  });
  if (!run) return false;
  const orders = await windowOrders(tenantId, adapter, windowDate);
  const stored = await storedEvidence(tenantId, adapter.channel, orders.map((o) => o.id), trigger);
  return orders.every((o) => stored.has(o.id));
}

/**
 * 这个法币通道能不能对这个租户跑逐笔复核(到期复核 / 历史回补):已接入对账适配器、能力声明为逐笔复核已实现
 * (§2.7 约束 2,没声明 = 不跑)、且这个租户用过这个通道(有过这个通道的法币单)。**只此一份**:到期复核与回补
 * 发起校验 / 执行器都读它(T9c 第②段从到期复核循环里原样抽出,判据一字未改)。
 */
export async function fiatReconChannelInUse(tenantId: string, channel: string): Promise<boolean> {
  if (!fiatAdapterOf(channel) || !fiatRecheckReady(channel)) return false;
  const has = await prisma.depositOrder.findFirst({ where: { tenantId, method: 'FIAT', channel }, select: { id: true } });
  return has !== null;
}

export interface FiatReconSweepEntry {
  tenantId: string; channel: string; windowDate: string; trigger: FiatRecheckTrigger;
  status: FiatReconRunResult['status'] | 'skipped_idempotent' | 'skipped_t7_done';
}

export interface FiatReconSweepSummary extends SweepFailures {
  ranAt: string;
  entries: FiatReconSweepEntry[];
  /** 本轮实际发出的查单次数。 */
  queries: number;
  /** 本轮结束时各窗口还没查到的单数合计(> 0 = 预算 / 时间不够,下一轮接着查)。 */
  pendingQueries: number;
}

/**
 * 每小时一轮:逐租户(起点按小时轮转)、逐已接入的法币通道,补扫回看范围内到期未复核的
 * (窗口, trigger)。`onlyTenantIds`:**只 E2E 用**(共享测试库上不扫别的会话的租户,L-189);
 * `budget`:E2E 用小预算测轮转。
 */
export async function runFiatReconSweep(
  now = new Date(), opts: { onlyTenantIds?: string[]; budget?: number; opsAlertFn?: (a: OpsAlert) => Promise<unknown> } = {},
): Promise<FiatReconSweepSummary> {
  const entries: FiatReconSweepEntry[] = [];
  const fail = failureNoter();
  const budget = newFiatQueryBudget(opts.budget ?? FIAT_RECON_QUERY_BUDGET_PER_ROUND);
  let pendingQueries = 0;
  const tenantsRaw = await prisma.tenant.findMany({
    where: { status: 'ACTIVE', ...(opts.onlyTenantIds ? { id: { in: opts.onlyTenantIds } } : {}) },
    orderBy: { id: 'asc' },
  });
  // 起点按小时轮转:全局预算不够时,排在后面的租户不会每一轮都分不到。
  const tenants = pickQueryBatch(tenantsRaw, tenantsRaw.length, roundRotation(now)).picked;
  for (const tenant of tenants) {
    try {
      for (const adapter of FIAT_CHANNEL_ADAPTERS) {
        if (!(await fiatReconChannelInUse(tenant.id, adapter.channel))) continue;
        for (const due of dueRecheckWindows(now, adapter.dayCutOffsetMin)) {
          try {
            if (due.trigger === 'MONTH_END' && await isD05WindowSettled(tenant.id, adapter, due.windowDate, 'RECHECK_T7')) {
              entries.push({ tenantId: tenant.id, channel: adapter.channel, windowDate: due.windowDate, trigger: due.trigger, status: 'skipped_t7_done' });
              continue;
            }
            if (await isD05WindowSettled(tenant.id, adapter, due.windowDate, due.trigger)) {
              entries.push({ tenantId: tenant.id, channel: adapter.channel, windowDate: due.windowDate, trigger: due.trigger, status: 'skipped_idempotent' });
              continue;
            }
            const r = await runD05ForTenantChannel(tenant, adapter.channel, due.windowDate, due.trigger, { now, budget, opsAlertFn: opts.opsAlertFn });
            pendingQueries += r.pendingQueries;
            entries.push({ tenantId: tenant.id, channel: adapter.channel, windowDate: due.windowDate, trigger: due.trigger, status: r.status });
          } catch (e) {
            fail.noteItem(e);
          }
        }
      }
    } catch (e) {
      fail.note(e);
    }
  }
  return { ranAt: now.toISOString(), entries, queries: budget.queriedOrderIds.length, pendingQueries, ...failureSummary(fail) };
}

// ── 自愈回查(给 `reconExceptionEscalate.ts` 用,D05 专属,不塞进 D01 的回查函数)──────────

/**
 * D05 复核单的自愈事实:订单现在的状态、已入账时 D20 闭合没有、用这张单**最近一次**对方查单存证
 * (任一 trigger)配我方现状重判一次。**不发查单**(见 `reconExceptionSelfHealSpec.ts` D05 段说明)。
 */
export async function gatherD05SelfHealFacts(tenantId: string, orderId: string | null): Promise<FiatRecheckHealFacts> {
  if (!orderId) return { orderFound: false };
  const order = await prisma.depositOrder.findFirst({ where: { id: orderId, tenantId, method: 'FIAT' }, select: ORDER_SELECT });
  if (!order) return { orderFound: false };
  const adapter = fiatAdapterOf(order.channel);
  const orderStatus = order.status as Extract<FiatRecheckHealFacts, { orderFound: true }>['orderStatus'];
  if (!adapter) {
    return { orderFound: true, orderStatus, ledgerLinked: null, rejudge: { outcome: 'unresolvable', reason: '该通道没有接入对账适配器' } };
  }
  const ledgerLinked = order.status === 'CREDITED'
    ? (await ledgerLinkCheckForOrder(tenantId, order)).verdict.outcome === 'consistent'
    : null;
  const latest = await prisma.reconObservation.findFirst({
    where: { tenantId, dimension: fiatObservationDimension(order.channel), factKey: { startsWith: fiatObservationFactKeyPrefix(order.id) } },
    orderBy: { observedAt: 'desc' },
    select: { raw: true },
  });
  if (!latest) return { orderFound: true, orderStatus, ledgerLinked, rejudge: { outcome: 'unresolvable', reason: '还没有对方查单存证' } };
  const row = toOurRow(order);
  const sourceAmounts = order.status === 'CREDITED' ? await journalSourceAmounts(tenantId, [order.id]) : new Map<string, string>();
  const ours = adapter.ourFact(row, { fallbackPaid: sourceAmounts.get(order.id) ?? null });
  const v = judgeFiatOrder(ours, adapter.theirFact(storedToRaw(latest.raw), adapter.queryKey(row)));
  const rejudge = v.outcome === 'mismatch' ? { outcome: 'mismatch' as const, detail: v.detail } : v;
  return { orderFound: true, orderStatus, ledgerLinked, rejudge };
}
