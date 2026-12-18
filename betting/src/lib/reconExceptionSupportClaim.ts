import 'server-only';
import crypto from 'node:crypto';
import { ethers } from 'ethers';
import type { DepositNetwork, Prisma, ReconException, ReconExceptionStatus, Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { writeAudit } from './audit';
import { DomainError } from './domainError';
import { persistentRateLimit } from './rateLimit';
import { networkConfig, isNetworkAllowed, ALL_NETWORKS } from './networks';
import { readPayoutTx, addrKey } from './payoutChainCheck';
import type { ChainTxRead } from './payoutDisputeSpec';
import { sgpayRuntime } from './fiatPay';
import { sgpayQueryDeposit, SgpayHttpError, type SgpayQueryPriority } from './sgpay';
import { SGPAY_CHANNEL } from './sgpaySpec';
import { fiatAdapterOf, type OurFiatOrderRow, type RawChannelQuery, type TheirFactResult } from './fiatChannelAdapter';
import { openOrRecur, type OpenOrRecurInput } from './reconExceptions';
import { KIND_REGISTRY, isRegisteredKind, reconExceptionKind } from './reconExceptionSpec';
import { tenantDayStr } from './reconEvidenceSpec';
import { reportTzOf } from './reportTz';
import type { PlayerClaimHealFacts } from './reconExceptionSelfHealSpec';
import {
  SUPPORT_CLAIM_CONCLUSIONS, SUPPORT_CLAIM_POINT_QUERY_TIMEOUT_MS, SUPPORT_CLAIM_RATE_LIMIT_PER_HOUR, SUPPORT_CLAIM_RETRY_STOPPED_NOTE,
  NOT_ACCEPTED_EXISTING_DETAIL, NOT_ACCEPTED_EXISTING_LABEL,
  normalizeClaimTxHash, txHashShapeHint, claimHashLookupVariants, judgeCryptoClaim, judgeFiatClaim, creditedTransfersOf,
  d01OursMissingInput, d05OursMissingInput, supportClaimDedupeKey, supportClaimSnapshots, parseSupportClaimRecord,
  playerReplyForExisting, supportClaimRetryStep, supportClaimRecheckNote, supportClaimReportNote, supportClaimNotAcceptedHealNote,
  decideExistingForClaim, belowMinTraceOf, type ExistingClaimDecision, type BelowMinTrace,
  type SupportClaimConclusion, type SupportClaimRecord, type ClaimTokenInfo,
} from './reconExceptionSupportClaimSpec';
import { isBelowMinPlaceholder, type OurOrderFact } from './cryptoReconSpec';
// 取数层的 TRON 复合事实键(只调用、不改):代建单 TRON 结论 ① 的事实键与 D01 同一把(T8h-2 (b) 连带)。
import { tronFactKey } from './chainEvidence';

/**
 * **客服代玩家建单 · 服务层**(战役「对账优化」T19b,PRD §4.5 客服侧,台账 D-597 / D-606)。`server-only`。
 *
 * 客服在「资金追踪」页替玩家报「充值没到账」:**限频 →(加密)该玩家这笔已入账就直接回已入账 → 按租户 + 哈希(法币按订单)加锁 →
 * 锁内先查本租户有没有未关闭的单挂着同一笔(有就并进、加一条笔记,不另建;加密挂着的全是清单外误报单 → 回「不收」,
 * 不并、不关,T8h-2)→ 当场点查一次(8 秒)→ 按结论建单 → 审计**。
 * 结论 → 建什么单 → 对玩家那句话,全部来自纯层 `reconExceptionSupportClaimSpec.ts` 的一张表。
 *
 * ── 红线 ─────────────────────────────────────────────────────────────────
 * · **绝不入账、绝不改订单状态**:本文件只读订单 / 地址 / 链上,只写差错单(经 `openOrRecur`)、笔记与审计。
 *   与差错台其余文件同一条 import 闸(`test/reconExceptionImportGuard.test.ts` 按文件名前缀自动扫到本文件):
 *   闭包里不许出现 `deposits.ts` / `ledger.ts` / `manualDeposit*.ts` / `withdrawals.ts` / `payout*.ts`(`payoutChainCheck.ts` 除外)。
 * · **不复用玩家端自助回扫**(它会直接入账)· **不用跨租户的 `findTxHashUse`** —— 每条查询都带本租户作用域。
 * · 点查复用现成的只读件:加密 `payoutChainCheck.readPayoutTx`(返回里有转账明细:收款地址 · 合约 · 金额 · 日志序号;
 *   自愈扫描那个 `defaultPointQuery` 只回「找没找到 / 金额等不等」,不够判收款方,所以不用它);
 *   法币 `sgpay.sgpayQueryDeposit`(客服当场 `high`,后台重试 `low`),翻译用法币适配器那一份。**不新写链上解析。**
 *
 * ── 后台重试(给自愈巡检用)───────────────────────────────────────────────
 * {@link refreshSupportClaimForSelfHeal}:只对本卡建的 `player_claim_unverified` 单(前缀闸在纯层)、只重试「核不了」「还没确认」、
 * 建单 72 小时截止、两次点查最小间隔 + 每轮预算(见纯层常量)。变成 ① → 建(或并进)系统同形态单,带回单号让巡检关掉原单;
 * 变成「不建单」一类(币种不收)→ 写笔记、带回 `notAccepted` 让巡检关掉原单(T8h-2 (c))。
 */

export class SupportClaimError extends DomainError {}

// ── 点查(可注入;生产默认走真实只读件)─────────────────────────────────────────

export interface SupportClaimQueries {
  readChain(tenant: Tenant, network: DepositNetwork, txHash: string): Promise<ChainTxRead>;
  queryFiat(tenant: Tenant, channel: string, queryKey: string, priority: SgpayQueryPriority): Promise<RawChannelQuery>;
}

export const DEFAULT_SUPPORT_CLAIM_QUERIES: SupportClaimQueries = {
  readChain: (tenant, network, txHash) => readPayoutTx(tenant, network, txHash),
  async queryFiat(tenant, channel, queryKey, priority) {
    if (channel !== SGPAY_CHANNEL) return { transportError: `通道「${channel}」暂不支持当场查单` };
    let rt: ReturnType<typeof sgpayRuntime>;
    try { rt = sgpayRuntime(tenant); } catch { return { transportError: '通道凭据解不开' }; }
    if (!rt) return { transportError: '通道未启用或凭据不全' };
    try {
      return { response: await sgpayQueryDeposit(rt, queryKey, { priority }) };
    } catch (e) {
      if (e instanceof SgpayHttpError) return { transportError: String(e.reason) };
      return { transportError: 'unknown' };
    }
  },
};

/** 包 8 秒超时;超时 / 抛错都翻成调用方给的「点查失败」值(拿不回来的那一半在后台继续跑,结果丢弃)。 */
async function withTimeout<T>(run: () => Promise<T>, onFail: (why: string) => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(onFail(`点查超时(${SUPPORT_CLAIM_POINT_QUERY_TIMEOUT_MS / 1000} 秒内没有返回)`)), SUPPORT_CLAIM_POINT_QUERY_TIMEOUT_MS);
  });
  try {
    return await Promise.race([run().catch((e: unknown) => onFail(`点查出错:${e instanceof Error ? e.message.slice(0, 120) : String(e)}`)), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ── 目标与结论 ──────────────────────────────────────────────────────────────

type Db = Prisma.TransactionClient;

const FIAT_ORDER_SELECT = {
  id: true, userId: true, channel: true, status: true, externalId: true, requestedAmount: true, requestedCurrency: true,
  metadata: true, creditedAt: true,
} as const;
type FiatOrderRow = Prisma.DepositOrderGetPayload<{ select: typeof FIAT_ORDER_SELECT }>;

type ClaimTarget =
  | { method: 'crypto'; network: DepositNetwork; txHash: string; rawHash: string }
  | { method: 'fiat'; orderRef: string; order: FiatOrderRow | null };

interface Evaluation {
  conclusion: SupportClaimConclusion;
  /** 给客服看的说明(人话)。 */
  detail: string;
  /** 节点 / 通道原始报错(只进差错单系统笔记给运营看,不返回给页面)。 */
  techDetail: string | null;
  creditedAt: Date | null;
  /** 结论 ① 时,与系统同形态单的建单入参(不含租户 / 来源 / 操作人)。 */
  system: Omit<OpenOrRecurInput, 'tenantId' | 'source' | 'actor' | 'actorLabel' | 'tx' | 'windowDay' | 'playerId'> | null;
}

function toOurRow(o: FiatOrderRow): OurFiatOrderRow {
  return { id: o.id, channel: o.channel, status: o.status, externalId: o.externalId, requestedAmount: o.requestedAmount, requestedCurrency: o.requestedCurrency, metadata: o.metadata };
}

/** TRON 20 字节 hex → base58(D01 快照里 TRON 地址是 base58,与观测归一后的写法一致)。 */
function tronHexToBase58(hex20: string): string {
  const payload = Buffer.from(`41${hex20}`, 'hex');
  const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest();
  return ethers.encodeBase58(Buffer.concat([payload, sha(sha(payload)).subarray(0, 4)]));
}

/** 按 D01 的地址写法显示(EVM `0x` 小写 · TRON base58)。 */
function displayAddr(network: DepositNetwork, key: string): string {
  return networkConfig(network).family === 'TRON' ? tronHexToBase58(key) : `0x${key}`;
}

async function evaluateCrypto(
  db: Db, tenant: Tenant, t: Extract<ClaimTarget, { method: 'crypto' }>, playerId: string, claimedAmount: string | null, queries: SupportClaimQueries,
): Promise<Evaluation> {
  const variants = claimHashLookupVariants(t.txHash, t.rawHash);
  // ⓪ 先看库:该玩家这笔哈希已有入账单 → 不点查、不建单(与锁内复查同一个 `creditedNow`)。
  const mine = await creditedNow(db, tenant.id, t, playerId);
  if (mine) return { conclusion: 'credited', detail: '该玩家这笔哈希的充值单我方已入账', techDetail: null, creditedAt: mine.at, system: null };

  const cfg = networkConfig(t.network);
  // 逐条查(不并发)。点查在事务外做(不占事务连接、不持锁),这里传进来的是 `prisma` 本身。
  const addrRows = await db.depositAddress.findMany({ where: { tenantId: tenant.id, userId: playerId, family: cfg.family }, select: { address: true } });
  // 本租户这笔哈希上的已入账单(任何玩家)。哪一笔转账算「已入账」交给纯层 `creditedTransfersOf`
  // (EVM 按序号;TRON 按 T8h-1 的「交易号 + 收款地址 + 合约」唯一匹配 —— T8h-2 (b) 连带,不再按序号比)。
  const creditedRows = await db.depositOrder.findMany({
    where: { tenantId: tenant.id, method: 'CRYPTO', txHash: { in: variants }, status: 'CREDITED' },
    select: { id: true, txHash: true, logIndex: true, address: true, tokenContract: true, receivedBaseUnits: true, creditedAt: true },
  });
  // T41:本租户这笔哈希上的「低于最低充值额」留痕单(任何玩家;判据 = D01 那一份 `isBelowMinPlaceholder`)。
  // 取数范围:本租户 · 加密 · 这笔哈希的几种写法;一笔交易里的转账不会多到上百条,`take` 只是防御上限。
  const belowMinRows = (await db.depositOrder.findMany({
    where: { tenantId: tenant.id, method: 'CRYPTO', txHash: { in: variants }, status: { not: 'CREDITED' } },
    select: { id: true, txHash: true, logIndex: true, address: true, tokenContract: true, receivedBaseUnits: true, metadata: true },
    orderBy: { createdAt: 'asc' }, take: BELOW_MIN_ROWS_CAP,
  })).filter((r) => isBelowMinPlaceholder(r.metadata));
  const playerAddr = new Map<string, string>();
  for (const r of addrRows) {
    const k = addrKey(t.network, r.address);
    if (k) playerAddr.set(k, cfg.family === 'EVM' ? r.address.toLowerCase() : r.address);
  }
  const tokens = new Map<string, ClaimTokenInfo>();
  for (const tok of cfg.tokens) {
    const k = addrKey(t.network, tok.contract);
    if (k) tokens.set(k, { symbol: tok.symbol, decimals: tok.decimals, contract: cfg.family === 'EVM' ? tok.contract.toLowerCase() : tok.contract });
  }
  const read = await withTimeout<ChainTxRead>(() => queries.readChain(tenant, t.network, t.txHash), (why) => ({ kind: 'unknown', why }));
  // 我方单一侧与点查转账过同一个归一(`addrKey`:EVM 小写去 0x · TRON hex20;哈希小写)再交纯层比。
  const orderFacts: OurOrderFact[] = creditedRows.map((r) => ({
    id: r.id, status: 'CREDITED', txHash: r.txHash ? normalizeClaimTxHash(r.txHash, cfg.family) : null,
    logIndex: r.logIndex, address: r.address ? addrKey(t.network, r.address) : null,
    tokenContractKey: r.tokenContract ? addrKey(t.network, r.tokenContract) : null,
    receivedBaseUnits: r.receivedBaseUnits, belowMinPlaceholder: false,
  }));
  const creditedByIndex = read.kind === 'mined' ? creditedTransfersOf(cfg.family, t.txHash, read.transfers, orderFacts) : new Map<number, string>();
  // 留痕单与点查转账的配对用同一个匹配(EVM 按序号、TRON 按「交易号 + 收款地址 + 合约」唯一匹配),不另写。
  const belowMinFacts: OurOrderFact[] = belowMinRows.map((r) => ({
    id: r.id, status: 'FAILED', txHash: r.txHash ? normalizeClaimTxHash(r.txHash, cfg.family) : null,
    logIndex: r.logIndex, address: r.address ? addrKey(t.network, r.address) : null,
    tokenContractKey: r.tokenContract ? addrKey(t.network, r.tokenContract) : null,
    receivedBaseUnits: r.receivedBaseUnits, belowMinPlaceholder: true,
  }));
  const belowMinTransfers = new Map<number, BelowMinTrace>();
  if (read.kind === 'mined' && belowMinFacts.length > 0) {
    for (const [logIndex, orderId] of creditedTransfersOf(cfg.family, t.txHash, read.transfers, belowMinFacts)) {
      belowMinTransfers.set(logIndex, belowMinTraceOf(belowMinRows.find((r) => r.id === orderId)?.metadata));
    }
  }
  const j = judgeCryptoClaim({
    read, playerAddressKeys: new Set(playerAddr.keys()), tokens, requiredConfirmations: cfg.confirmations,
    creditedLogIndexes: new Set(creditedByIndex.keys()), belowMinTransfers, claimedAmount,
  });
  if (j.conclusion === 'credited') {
    const orderId = creditedByIndex.get(j.transfer.logIndex);
    const at = creditedRows.find((r) => r.id === orderId)?.creditedAt ?? null;
    return { conclusion: 'credited', detail: j.detail, techDetail: null, creditedAt: at, system: null };
  }
  if (j.conclusion === 'confirmed_missing') {
    const fromDisplay = displayAddr(t.network, j.transfer.from);
    const toDisplay = playerAddr.get(j.transfer.to) ?? displayAddr(t.network, j.transfer.to);
    const input = d01OursMissingInput({
      network: t.network, txHash: t.txHash, transfer: j.transfer, fromDisplay, toDisplay,
      // TRON:与 D01 同一把无序号事实键(取数层 `tronFactKey`,直接调),同一笔转账只一张单(T8h-2 (b) 连带)。
      ...(cfg.family === 'TRON'
        ? { noIndexFactKey: tronFactKey({ transaction_id: t.txHash, from: fromDisplay, to: toDisplay, value: j.transfer.baseUnits.toString() }, j.transfer.symbol) }
        : {}),
    });
    return {
      conclusion: j.conclusion, detail: j.detail, techDetail: null, creditedAt: null,
      system: { dimension: 'D01', kind: reconExceptionKind('ours_missing'), dedupeKey: input.dedupeKey, oursSnapshot: input.oursSnapshot, theirsSnapshot: input.theirsSnapshot, chainRef: input.chainRef },
    };
  }
  return { conclusion: j.conclusion, detail: j.detail, techDetail: j.conclusion === 'lookup_failed' ? j.techDetail : null, creditedAt: null, system: null };
}

async function evaluateFiat(
  db: Db, tenant: Tenant, t: Extract<ClaimTarget, { method: 'fiat' }>, playerId: string, claimedAmount: string | null,
  priority: SgpayQueryPriority, queries: SupportClaimQueries,
): Promise<Evaluation> {
  // 重读订单现状(解析单号时读的那一份可能已过时,比如刚入账);写单前还会在锁内再复查一次是否已入账。
  const o = t.order ? await db.depositOrder.findFirst({ where: { id: t.order.id, tenantId: tenant.id, method: 'FIAT' }, select: FIAT_ORDER_SELECT }) : null;
  const adapter = o ? fiatAdapterOf(o.channel) : null;
  let theirs: TheirFactResult | null = null;
  if (o && o.userId === playerId && o.status !== 'CREDITED') {
    if (!adapter) theirs = { ok: false, reason: `通道「${o.channel}」没有接入对账适配器,核不了` };
    else {
      const key = adapter.queryKey(toOurRow(o));
      const raw = await withTimeout<RawChannelQuery>(() => queries.queryFiat(tenant, o.channel, key, priority), (why) => ({ transportError: why }));
      theirs = adapter.theirFact(raw, key);
    }
  }
  const j = judgeFiatClaim({ order: o ? { belongsToPlayer: o.userId === playerId, status: o.status } : null, theirs, claimedAmount });
  if (j.conclusion === 'credited') return { conclusion: 'credited', detail: j.detail, techDetail: null, creditedAt: o?.creditedAt ?? null, system: null };
  if (j.conclusion === 'confirmed_missing' && o && adapter && j.fact) {
    const input = d05OursMissingInput({ orderId: o.id, orderStatus: o.status, ours: adapter.ourFact(toOurRow(o)), theirs: j.fact, detail: j.detail });
    return {
      conclusion: j.conclusion, detail: j.detail, techDetail: null, creditedAt: null,
      system: {
        dimension: 'D05', kind: reconExceptionKind('ours_missing'), dedupeKey: input.dedupeKey, orderId: input.orderId,
        oursSnapshot: input.oursSnapshot, theirsSnapshot: input.theirsSnapshot,
        ...(input.diffMinor !== undefined ? { diffMinor: input.diffMinor, diffUnit: input.diffUnit } : {}),
      },
    };
  }
  return { conclusion: j.conclusion, detail: j.detail, techDetail: j.techDetail ?? null, creditedAt: null, system: null };
}

function evaluate(
  db: Db, tenant: Tenant, target: ClaimTarget, playerId: string, claimedAmount: string | null,
  priority: SgpayQueryPriority, queries: SupportClaimQueries,
): Promise<Evaluation> {
  return target.method === 'crypto'
    ? evaluateCrypto(db, tenant, target, playerId, claimedAmount, queries)
    : evaluateFiat(db, tenant, target, playerId, claimedAmount, priority, queries);
}

function lockKeyOf(tenantId: string, target: ClaimTarget): string {
  if (target.method === 'crypto') return `recon-support-claim:${tenantId}:hash:${target.txHash}`;
  return target.order ? `recon-support-claim:${tenantId}:order:${target.order.id}` : `recon-support-claim:${tenantId}:ref:${target.orderRef}`;
}

/** 同一笔(租户 + 归一哈希 / 订单)的咨询锁。只在短事务里拿:**点查一律在锁外、事务外做**(返修 r1)。 */
async function lockTarget(tx: Db, tenantId: string, target: ClaimTarget): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKeyOf(tenantId, target)}, 0))`;
}

/** 这笔现在是不是已入账(锁内复查用:点查在锁外做,点查期间可能刚入账)。 */
async function creditedNow(db: Db, tenantId: string, target: ClaimTarget, playerId: string): Promise<{ at: Date | null } | null> {
  if (target.method === 'crypto') {
    const row = await db.depositOrder.findFirst({
      where: { tenantId, method: 'CRYPTO', userId: playerId, txHash: { in: claimHashLookupVariants(target.txHash, target.rawHash) }, status: 'CREDITED' },
      orderBy: { creditedAt: 'asc' }, select: { creditedAt: true },
    });
    return row ? { at: row.creditedAt } : null;
  }
  if (!target.order) return null;
  const row = await db.depositOrder.findFirst({
    where: { id: target.order.id, tenantId, method: 'FIAT', status: 'CREDITED' }, select: { creditedAt: true },
  });
  return row ? { at: row.creditedAt } : null;
}

const OPEN_STATUSES: ReconExceptionStatus[] = ['OPEN', 'CLAIMED', 'PENDING_REVIEW'];

/** 一笔哈希上最多取几张「低于最低额」留痕单(防御上限;一笔交易的转账条数远小于它)。 */
const BELOW_MIN_ROWS_CAP = 50;

/**
 * 查:本租户有没有**未关闭**的单挂着同一笔,并不并(加密按归一哈希的各种写法匹配 `chainRef`;法币按订单,查不到订单按本卡的去重键)。
 * 加密(T8h-2 (d),PO 定 A):挂着的单全是清单外误报单 → `not_accepted`(不并、不关、不加笔记);判据在纯层
 * `decideExistingForClaim`(用单上快照的合约,不点查)。法币不涉及币种,照旧:有就并。
 */
async function decideExisting(db: Db, tenantId: string, target: ClaimTarget): Promise<ExistingClaimDecision<ReconException>> {
  if (target.method === 'crypto') {
    const rows = await db.reconException.findMany({
      where: { tenantId, status: { in: OPEN_STATUSES }, chainRef: { in: claimHashLookupVariants(target.txHash, target.rawHash) } },
      orderBy: { firstSeenAt: 'asc' },
    });
    const cfg = networkConfig(target.network);
    return decideExistingForClaim(rows, cfg.family, cfg.tokens.map((tok) => tok.contract), (c) => addrKey(target.network, c));
  }
  const row = target.order
    ? await db.reconException.findFirst({ where: { tenantId, status: { in: OPEN_STATUSES }, orderId: target.order.id }, orderBy: { firstSeenAt: 'asc' } })
    : await db.reconException.findFirst({
      where: { tenantId, status: { in: OPEN_STATUSES }, dedupeKey: supportClaimDedupeKey({ method: 'fiat', orderId: null, orderRef: target.orderRef }) },
    });
  return row ? { action: 'merge', row } : { action: 'none' };
}

// ── 客服代建单(接口入口)─────────────────────────────────────────────────────

export type SupportClaimInput =
  | { method: 'crypto'; player: string; network: string; txHash: string; claimedAmount?: string | null; note?: string | null }
  | { method: 'fiat'; player: string; orderRef: string; claimedAmount?: string | null; note?: string | null };

export interface SupportClaimExceptionView {
  id: string; kind: string; kindLabel: string; dimension: string; severity: string; status: string; source: string;
}

export interface SupportClaimResult {
  /**
   * `credited` 已入账、不建单 · `not_accepted` 币种不是本平台收的、不建单(T8g,PO D-616;T8h-2 起也含「同一笔挂着的
   * 全是清单外误报单」—— 不并、不关)· `created` 新建 ·
   * `merged` 并进已有未关闭单(没点查)· `recurred` 同一去重键的旧单(复现口径)。
   */
  outcome: 'credited' | 'not_accepted' | 'created' | 'merged' | 'recurred';
  /** 这次的结论;并进已有单时是那张单记着的结论(不是本卡建的单则为 `null`)。 */
  conclusion: SupportClaimConclusion | null;
  conclusionLabel: string;
  /** 对玩家说(页面原样给客服)。 */
  playerReply: string;
  detail: string;
  /** ⓪ 时的入账时刻。 */
  creditedAt: Date | null;
  exception: SupportClaimExceptionView | null;
  player: { id: string; username: string };
}

function exceptionView(e: ReconException): SupportClaimExceptionView {
  return {
    id: e.id, kind: e.kind, kindLabel: isRegisteredKind(e.kind) ? KIND_REGISTRY[e.kind].label : e.kind,
    dimension: e.dimension, severity: e.severity, status: e.status, source: e.source,
  };
}

const trimOrNull = (v: string | null | undefined): string | null => {
  const s = (v ?? '').trim();
  return s ? s : null;
};

export async function reportMissingDeposit(p: {
  tenantId: string; operatorId: string; operatorLabel: string; input: SupportClaimInput;
  /** 测试注入(E2E 走真实只读件 + 本地桩,不注入)。 */
  queries?: SupportClaimQueries;
}): Promise<SupportClaimResult> {
  const queries = p.queries ?? DEFAULT_SUPPORT_CLAIM_QUERIES;
  const { tenantId } = p;
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
  if (!tenant) throw new SupportClaimError('租户不存在', 404);
  const playerQ = (p.input.player ?? '').trim();
  if (!playerQ) throw new SupportClaimError('请填写玩家(用户名或玩家 id)');
  const player = await prisma.user.findFirst({
    where: { tenantId, OR: [{ id: playerQ }, { username: { equals: playerQ, mode: 'insensitive' } }] },
    select: { id: true, username: true },
  });
  if (!player) throw new SupportClaimError('本租户查不到这个玩家(按用户名或玩家 id)');
  const claimedAmount = trimOrNull(p.input.claimedAmount);
  if (claimedAmount !== null && !/^\d+(\.\d+)?$/.test(claimedAmount)) throw new SupportClaimError('玩家说的金额只能填数字(可带小数),不确定就留空');
  const note = trimOrNull(p.input.note);

  let target: ClaimTarget;
  if (p.input.method === 'crypto') {
    const network = p.input.network as DepositNetwork;
    if (!(ALL_NETWORKS as string[]).includes(network)) throw new SupportClaimError('请选择链');
    if (!isNetworkAllowed(network)) throw new SupportClaimError('这条链当前未开放');
    const family = networkConfig(network).family;
    const txHash = normalizeClaimTxHash(p.input.txHash, family);
    if (!txHash) throw new SupportClaimError(`交易哈希格式不对:这条链的哈希是${txHashShapeHint(family)}`);
    target = { method: 'crypto', network, txHash, rawHash: (p.input.txHash ?? '').trim() };
  } else {
    const orderRef = (p.input.orderRef ?? '').trim();
    if (!orderRef) throw new SupportClaimError('请填写订单号(我方单号或通道单号)');
    const order = await prisma.depositOrder.findFirst({
      where: { tenantId, method: 'FIAT', OR: [{ id: orderRef }, { payerRef: orderRef }, { externalId: orderRef }] },
      orderBy: { createdAt: 'desc' }, select: FIAT_ORDER_SELECT,
    });
    target = { method: 'fiat', orderRef, order };
  }

  // 限频:每名操作员每小时 30 张(键带租户与操作员)。超了拒绝并说原因;不走审批(建单不动钱)。
  const rl = await persistentRateLimit(`recon-support-claim:${tenantId}:${p.operatorId}`, SUPPORT_CLAIM_RATE_LIMIT_PER_HOUR, 3_600_000);
  if (!rl.ok) {
    throw new SupportClaimError(
      `你这一小时已代玩家建了 ${SUPPORT_CLAIM_RATE_LIMIT_PER_HOUR} 张单,达到上限(防止误操作刷单);约 ${Math.max(1, Math.ceil(rl.retryAfterMs / 60_000))} 分钟后可以继续`,
      429,
    );
  }
  const windowDay = tenantDayStr(new Date(), await reportTzOf(tenantId));

  const ctx: MergeCtx = { tenantId, operatorId: p.operatorId, operatorLabel: p.operatorLabel, note, player, target };

  // ⓪ 加密:「该玩家这笔已入账」的库内检查放在并入判断**之前**(T8h-2 (d)):已入账 → 回已入账,不并进任何单、不点查
  // (否则 T8h-1 之前留下的 TRON「我方漏单」误报单会把一笔早已到账的钱说成「正在处理」)。
  if (target.method === 'crypto') {
    const mine = await creditedNow(prisma, tenantId, target, player.id);
    if (mine) return creditedResult('该玩家这笔哈希的充值单我方已入账', mine.at, player);
  }
  // 同一笔只一张单(返修 r1:点查挪到事务外,事务只做「加锁 → 复查 → 写」,不再持锁 / 占连接等外网):
  // ① 先无锁看一眼已有未关闭单 → 有就在短事务里加锁复查后并进(不点查);挂着的全是清单外误报单 → 回「不收」,不并、不关、不点查;
  const pre = await decideExisting(prisma, tenantId, target);
  if (pre.action === 'not_accepted') return notAcceptedResult('wrong_token', NOT_ACCEPTED_EXISTING_DETAIL, player, NOT_ACCEPTED_EXISTING_LABEL);
  if (pre.action === 'merge') {
    const merged = await prisma.$transaction(async (tx) => {
      await lockTarget(tx, tenantId, target);
      const d = await decideExisting(tx, tenantId, target);
      if (d.action === 'not_accepted') return notAcceptedResult('wrong_token', NOT_ACCEPTED_EXISTING_DETAIL, player, NOT_ACCEPTED_EXISTING_LABEL);
      return d.action === 'merge' ? mergeIntoExisting(tx, d.row, ctx) : null;
    });
    if (merged) return merged; // 加锁复查时那张单刚被关掉 → 按没有已有单往下走
  }
  // ② 事务外点查(最长 8 秒);③ 短事务:加锁 → 复查已有(此刻有了可并的就并进、丢弃点查结果)→ 复查是否刚入账 → 建单 / 笔记 / 审计。
  // 事务选项用全局默认(maxWait 5s / timeout 15s,`prisma.ts`):锁只被同一笔的短事务持有,不会久等。
  const ev = await evaluate(prisma, tenant, target, player.id, claimedAmount, 'high', queries);
  if (ev.conclusion === 'credited') return creditedResult(ev.detail, ev.creditedAt, player);
  // T8g:结论表说「不建单」的其余结论(币种不是本平台收的 · T41 起还有「低于最低充值额,按规则不入账」)→ 直接回话术,
  // 不落任何单(PO D-616「系统不用管」;低于最低额与 D01 勾对「一致、不建单」同一口径)。
  if (SUPPORT_CLAIM_CONCLUSIONS[ev.conclusion].ticket === 'none') return notAcceptedResult(ev.conclusion, ev.detail, player);
  return prisma.$transaction(async (tx) => {
    await lockTarget(tx, tenantId, target);
    // 点查期间刚冒出来的清单外误报单(`not_accepted`)不拦:点查结果更新鲜,照它建单。
    const existing = await decideExisting(tx, tenantId, target);
    if (existing.action === 'merge') return mergeIntoExisting(tx, existing.row, ctx);
    const late = await creditedNow(tx, tenantId, target, player.id);
    if (late) return creditedResult(target.method === 'crypto' ? '该玩家这笔哈希的充值单我方已入账' : '这张订单我方已入账', late.at, player);
    const now = new Date();
    const entry = SUPPORT_CLAIM_CONCLUSIONS[ev.conclusion];

    let res: { exception: ReconException; created: boolean };
    if (ev.system) {
      res = await openOrRecur({
        ...ev.system, tenantId, source: 'SUPPORT', playerId: player.id, windowDay, actor: p.operatorId, actorLabel: p.operatorLabel, tx,
      } as OpenOrRecurInput);
    } else {
      const rec: SupportClaimRecord = {
        v: 1, method: target.method,
        network: target.method === 'crypto' ? target.network : null, txHash: target.method === 'crypto' ? target.txHash : null,
        orderRef: target.method === 'fiat' ? target.orderRef : null, orderId: target.method === 'fiat' ? target.order?.id ?? null : null,
        playerId: player.id, claimedAmount, note, reportedById: p.operatorId, reportedAt: now.toISOString(),
        conclusion: ev.conclusion, detail: ev.detail, attempts: 1, lastCheckedAt: now.toISOString(),
      };
      const snaps = supportClaimSnapshots(rec);
      res = await openOrRecur({
        tenantId, source: 'SUPPORT', dimension: target.method === 'crypto' ? 'D01' : 'D05', kind: reconExceptionKind('player_claim_unverified'),
        dedupeKey: target.method === 'crypto'
          ? supportClaimDedupeKey({ method: 'crypto', network: target.network, txHash: target.txHash })
          : supportClaimDedupeKey({ method: 'fiat', orderId: target.order?.id ?? null, orderRef: target.orderRef }),
        oursSnapshot: snaps.oursSnapshot, theirsSnapshot: snaps.theirsSnapshot, evidenceKey: ev.conclusion,
        chainRef: target.method === 'crypto' ? target.txHash : null, orderId: target.method === 'fiat' ? target.order?.id ?? null : null,
        playerId: player.id, windowDay, actor: p.operatorId, actorLabel: p.operatorLabel, tx,
      });
    }
    await tx.reconExceptionNote.create({
      data: {
        tenantId, exceptionId: res.exception.id, authorId: p.operatorId, kind: 'system_event',
        body: supportClaimReportNote({ operatorLabel: p.operatorLabel, at: now, conclusion: ev.conclusion, detail: ev.detail, techDetail: ev.techDetail, note, merged: false }),
      },
    });
    await writeAudit({
      tenantId, actorLabel: p.operatorLabel,
      action: res.created ? 'recon.exception.support_reported' : 'recon.exception.support_merged',
      targetType: 'ReconException', targetId: res.exception.id,
      metadata: {
        playerId: player.id, method: target.method, conclusion: ev.conclusion,
        ...(target.method === 'crypto' ? { network: target.network, txHash: target.txHash } : { orderRef: target.orderRef }),
      },
      tx,
    });
    const fresh = (await tx.reconException.findFirst({ where: { id: res.exception.id, tenantId } })) ?? res.exception;
    return {
      outcome: res.created ? 'created' : 'recurred', conclusion: ev.conclusion, conclusionLabel: entry.label, playerReply: entry.playerReply,
      detail: ev.detail, creditedAt: null, exception: exceptionView(fresh), player,
    } satisfies SupportClaimResult;
  });
}

interface MergeCtx {
  tenantId: string; operatorId: string; operatorLabel: string; note: string | null;
  player: { id: string; username: string }; target: ClaimTarget;
}

/** 结论表 `ticket: 'none'` 且不是已入账的结论(「币种不对」· T41 起「低于最低充值额」):不建单,原样回结论与对玩家那句话。 */
function notAcceptedResult(
  conclusion: SupportClaimConclusion, detail: string, player: { id: string; username: string }, label?: string,
): SupportClaimResult {
  const entry = SUPPORT_CLAIM_CONCLUSIONS[conclusion];
  return { outcome: 'not_accepted', conclusion, conclusionLabel: label ?? entry.label, playerReply: entry.playerReply, detail, creditedAt: null, exception: null, player };
}

function creditedResult(detail: string, at: Date | null, player: { id: string; username: string }): SupportClaimResult {
  const entry = SUPPORT_CLAIM_CONCLUSIONS.credited;
  return { outcome: 'credited', conclusion: 'credited', conclusionLabel: entry.label, playerReply: entry.playerReply, detail, creditedAt: at, exception: null, player };
}

/** 并进已有未关闭单:加一条「客服代玩家反馈」笔记 + 审计,不点查、不另建。调用方已在同一事务里加锁并复查过。 */
async function mergeIntoExisting(tx: Db, existing: ReconException, c: MergeCtx): Promise<SupportClaimResult> {
  const { tenantId, target, player } = c;
  const stored = existing.kind === 'player_claim_unverified' ? parseSupportClaimRecord(existing.oursSnapshot)?.conclusion ?? null : null;
  await tx.reconExceptionNote.create({
    data: {
      tenantId, exceptionId: existing.id, authorId: c.operatorId, kind: 'system_event',
      body: supportClaimReportNote({ operatorLabel: c.operatorLabel, at: new Date(), conclusion: null, detail: null, note: c.note, merged: true }),
    },
  });
  await writeAudit({
    tenantId, actorLabel: c.operatorLabel, action: 'recon.exception.support_merged', targetType: 'ReconException', targetId: existing.id,
    metadata: { playerId: player.id, method: target.method, merged: true, ...(target.method === 'crypto' ? { network: target.network, txHash: target.txHash } : { orderRef: target.orderRef }) },
    tx,
  });
  return {
    outcome: 'merged', conclusion: stored, conclusionLabel: stored ? SUPPORT_CLAIM_CONCLUSIONS[stored].label : '同一笔已有未关闭的差错单(没有另建,已追加反馈)',
    playerReply: playerReplyForExisting(existing.kind, stored), detail: '同一笔已有未关闭的差错单,并进这张、加了一条笔记,没有另建',
    creditedAt: null, exception: exceptionView(existing), player,
  };
}

// ── 后台重试(自愈巡检调用)───────────────────────────────────────────────────

/** 一轮自愈巡检里共用的点查预算(全库合计)。 */
export interface SupportClaimRetryBudget { remaining: number }

async function creditedNowFor(tenantId: string, rec: SupportClaimRecord): Promise<boolean> {
  if (rec.method === 'crypto') {
    const txHash = rec.txHash!;
    const n = await prisma.depositOrder.count({
      where: { tenantId, method: 'CRYPTO', userId: rec.playerId, txHash: { in: claimHashLookupVariants(txHash, txHash) }, status: 'CREDITED' },
    });
    return n > 0;
  }
  if (!rec.orderId) return false;
  return (await prisma.depositOrder.count({ where: { id: rec.orderId, tenantId, method: 'FIAT', status: 'CREDITED' } })) > 0;
}

/**
 * 自愈巡检对一张**本卡建的** `player_claim_unverified` 单取事实(前缀闸由调用方先过 `selfHealGateOpen`)。
 * 只有「核不了」「还没确认」会动:我方后来入账了 → `creditedNow`;按节奏(72 小时截止 · 最小间隔 · 每轮预算)
 * 重新点查一次(`low`):变成 ① → 建(或并进)系统同形态单、在本单写「已转为 <单号>」并把单号带回;
 * 变成「不建单」一类(币种不收)→ 在本单写一条笔记、带回 `notAccepted`(巡检据此关单,T8h-2 (c));
 * 变成别的结论 → 改写本单快照上的结论(变了才写笔记),不关。**不入账、不改订单。**
 */
export async function refreshSupportClaimForSelfHeal(
  row: { id: string; tenantId: string; firstSeenAt: Date; oursSnapshot: unknown },
  opts: { now: Date; budget: SupportClaimRetryBudget; queries?: SupportClaimQueries },
): Promise<PlayerClaimHealFacts> {
  const rec = parseSupportClaimRecord(row.oursSnapshot);
  if (!rec) return { snapshotOk: false };
  const retryable = SUPPORT_CLAIM_CONCLUSIONS[rec.conclusion].retryable;
  const idle: PlayerClaimHealFacts = { snapshotOk: true, retryable, creditedNow: false, convertedTo: null, notAccepted: false };
  if (!retryable) return idle; // 「查不到」「地址不对」「金额不符」:不查、不关
  if (await creditedNowFor(row.tenantId, rec)) return { ...idle, creditedNow: true };

  const stopNoted = (await prisma.reconExceptionNote.count({
    where: { tenantId: row.tenantId, exceptionId: row.id, kind: 'system_event', body: SUPPORT_CLAIM_RETRY_STOPPED_NOTE },
  })) > 0;
  const step = supportClaimRetryStep({
    conclusion: rec.conclusion, firstSeenAt: row.firstSeenAt, lastCheckedAt: new Date(rec.lastCheckedAt), now: opts.now, stopNoted,
  });
  if (step === 'stop') {
    await prisma.reconExceptionNote.create({
      data: { tenantId: row.tenantId, exceptionId: row.id, authorId: null, kind: 'system_event', body: SUPPORT_CLAIM_RETRY_STOPPED_NOTE },
    });
    return idle;
  }
  if (step !== 'query' || opts.budget.remaining <= 0) return idle; // 预算用完:本轮不查,下一轮接着(本轮查过的单有最小间隔,会让位)
  opts.budget.remaining -= 1;

  const tenant = await prisma.tenant.findUnique({ where: { id: row.tenantId } });
  if (!tenant) return idle;
  const queries = opts.queries ?? DEFAULT_SUPPORT_CLAIM_QUERIES;
  let target: ClaimTarget;
  if (rec.method === 'crypto') {
    target = { method: 'crypto', network: rec.network as DepositNetwork, txHash: rec.txHash!, rawHash: rec.txHash! };
  } else {
    const order = rec.orderId
      ? await prisma.depositOrder.findFirst({ where: { id: rec.orderId, tenantId: row.tenantId, method: 'FIAT' }, select: FIAT_ORDER_SELECT })
      : null;
    target = { method: 'fiat', orderRef: rec.orderRef!, order };
  }
  const windowDay = tenantDayStr(opts.now, await reportTzOf(row.tenantId));

  // 返修 r1:点查在事务外做(巡检里顺序点查,最坏每张 8 秒,不能每张都占一条事务连接 + 持锁);
  // 事务里只「加锁 → 复查这张单仍待处理 / 处理中、且没被别的轮次在我点查期间更新过 → 写」。
  const ev = await evaluate(prisma, tenant, target, rec.playerId, rec.claimedAmount, 'low', queries);
  if (ev.conclusion === 'credited') return { ...idle, creditedNow: true };
  return prisma.$transaction(async (tx) => {
    await lockTarget(tx, row.tenantId, target);
    const cur = await tx.reconException.findFirst({ where: { id: row.id, tenantId: row.tenantId } });
    if (!cur || (cur.status !== 'OPEN' && cur.status !== 'CLAIMED')) return idle; // 点查期间被人处理了
    const curRec = parseSupportClaimRecord(cur.oursSnapshot);
    if (!curRec || curRec.lastCheckedAt !== rec.lastCheckedAt) return idle; // 别的轮次已经更新过:本次点查结果作废
    if (await creditedNow(tx, row.tenantId, target, rec.playerId)) return { ...idle, creditedNow: true };
    if (ev.system) {
      const res = await openOrRecur({
        ...ev.system, tenantId: row.tenantId, source: 'SUPPORT', playerId: rec.playerId, windowDay,
        actor: null, actorLabel: '系统(客服代建单后台重试)', tx,
      } as OpenOrRecurInput);
      await tx.reconExceptionNote.create({
        data: { tenantId: row.tenantId, exceptionId: row.id, authorId: null, kind: 'system_event', body: `后台重新点查:${ev.detail}。已转为 ${res.exception.id}(${ev.system.dimension} ${KIND_REGISTRY.ours_missing.label}),本单随之自愈关闭` },
      });
      await tx.reconExceptionNote.create({
        data: { tenantId: row.tenantId, exceptionId: res.exception.id, authorId: null, kind: 'system_event', body: `由客服代建单 ${row.id} 后台重新点查转来(${ev.detail})` },
      });
      return { ...idle, convertedTo: res.exception.id };
    }
    // T8h-2 (c):重查结论落到结论表「不建单」一类(`credited` 已在上面返回,剩下的是「币种不收」· T41 起还有「低于最低充值额」)——
    // 与建单时直接回「不收」、不落单同一口径:写一条系统笔记,带回 `notAccepted`,由自愈巡检按现有 `autoClearException`
    // 关单(状态「已自愈」+ 审计 `recon.exception.autocleared`)。不改快照(改成不重试的结论,关单撞冲突时下一轮就不会再来),
    // 不走审批、不通知。
    if (SUPPORT_CLAIM_CONCLUSIONS[ev.conclusion].ticket === 'none') {
      await tx.reconExceptionNote.create({
        data: { tenantId: row.tenantId, exceptionId: row.id, authorId: null, kind: 'system_event', body: supportClaimNotAcceptedHealNote(rec.conclusion, ev.conclusion, ev.detail) },
      });
      return { ...idle, notAccepted: true };
    }
    const next: SupportClaimRecord = { ...rec, conclusion: ev.conclusion, detail: ev.detail, attempts: rec.attempts + 1, lastCheckedAt: opts.now.toISOString() };
    const snaps = supportClaimSnapshots(next);
    // 只改快照、**不加版本号**:快照不参与任何状态迁移判定,加版本号会让运营同一时刻的认领 / 关单无端撞「已被别人处理」。
    // 条件仍带版本号与状态 —— 锁内读完之后被人动过就不写(下一轮再来)。
    const upd = await tx.reconException.updateMany({
      where: { id: cur.id, tenantId: row.tenantId, version: cur.version, status: { in: ['OPEN', 'CLAIMED'] } },
      data: { oursSnapshot: snaps.oursSnapshot as Prisma.InputJsonValue, theirsSnapshot: snaps.theirsSnapshot as Prisma.InputJsonValue },
    });
    if (upd.count > 0 && ev.conclusion !== rec.conclusion) {
      // 结论变了才写(变成「核不了」时带原始报错给运营看);同一结论反复重查不刷笔记(72 小时最多 144 次)。
      await tx.reconExceptionNote.create({
        data: { tenantId: row.tenantId, exceptionId: row.id, authorId: null, kind: 'system_event', body: supportClaimRecheckNote(rec.conclusion, ev.conclusion, ev.detail, ev.techDetail) },
      });
    }
    return { snapshotOk: true, retryable: SUPPORT_CLAIM_CONCLUSIONS[ev.conclusion].retryable, creditedNow: false, convertedTo: null, notAccepted: false };
  });
}
