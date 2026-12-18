import 'server-only';
import { Prisma, type DepositNetwork, type Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { networkConfig, familyOf, isNetworkAllowed, type TokenConfig } from './networks';
import { tenantRpcUrl, tenantTronApiKey, treasuryAddressSet, liveNetworks } from './custody';
import { fundedDepositTargets } from './fundedAddresses';
import { defaultD04Reader, type D04ChainReader } from './cryptoBalanceScreen';
import { readPayoutTx } from './payoutChainCheck';
import type { ChainTxRead } from './payoutDisputeSpec';
import { reportTzOf } from './reportTz';
import { tenantDayStr } from './reconEvidenceSpec';
import { dayWindowBounds } from './chainEvidenceSpec';
import { recordBalanceSnapshot, recordSourceAttempt, latestRun, latestRunAnyWindow } from './reconEvidence';
import { openOrRecur, ReconExceptionConflictError } from './reconExceptions';
import { reconExceptionKind, UNCLOSED_RECON_EXCEPTION_STATUSES } from './reconExceptionSpec';
import { unidentifiedInflowSummary } from './reconExceptionInflow';
import { summarizeUnidentifiedInflows } from './reconExceptionInflowSpec';
import { countedDepositWhere, countedSweepWhere, contractKey, addressKey } from './cryptoBalanceScreenSpec';
import { withdrawalNetBaseUnits } from './cryptoReconSpec';
import { FIAT_CHANNEL_ADAPTERS, fiatAdapterOf, type FiatChannelAdapter } from './fiatChannelAdapter';
import { fiatBalanceReconReady } from './reconChannelCapability';
import { windowOurs } from './fiatBalanceRecon';
import { findAnchorSheet } from './reconBalanceSheetRead';
import { dailySnapshots, channelDayOf, addChannelDays } from './fiatBalanceSpec';
import { usdCentsFromBaseUnits } from './fundsMath';
import { failureNoter, failureSummary, type SweepFailures } from './sweepFailures';
import {
  cryptoChannelKey, fiatChannelKey, parseChannelKey, sheetDimensionOf, reconUnbalancedDedupeKey, sheetSourceKey,
  directionRuleOfException, exceptionAmount, unrecoveredContribution, attributeException, inclusionAtCutoff,
  payoutChainPhase, sweepChainPhase, DEBITED_PAYOUT_STATUSES, SheetItemsBuilder, judgeSheet, itemsToJson,
  CRYPTO_SHEET_LAG_MS, CRYPTO_SHEET_WAIT_D04_MS, BalanceSheetSpecError,
  type ChainFamily, type ExceptionRowForSheet, type AttributionLookups, type SheetItem, type SheetJudgement, type DebitedPayoutStatus,
} from './reconBalanceSheetSpec';

/**
 * **准调节表(D22 / D23)· 执行层**(T15 第②段,战役「对账优化」)。`server-only`。
 * 判定口径(方向表、三态、期初口径 C、通道归属、在途判定)全在纯层 `reconBalanceSheetSpec.ts`;本文件只取数、落库、建单。
 *
 * ── 我方应有余额的唯一来源 ──────────────────────────────────────────────────────────
 * {@link channelExpectedBalance}(D22「应有余额」、调节表「我方余额」、T21 期初分录将来都调它)。
 * 调节表内部走同一个 {@link cryptoOursDetail} / {@link fiatOursDetail},**不另算一份**(E2E ⑥ 直接断言同一个值)。
 *   · 加密 = Σ 计入的入账(已入账 + 低于最小额留痕,判据与 D04 共用 `countedDepositWhere`)− Σ 已扣款出款净额
 *     (净额与 D02 共用 `withdrawalNetBaseUnits`;已扣款 = QUEUED / SENT / CONFIRMED / STALLED / DISPUTED);
 *     归集是通道内部搬运,不计。只算 `createdAt ≤ 截止时刻` 的单据。
 *   · 法币 = 链式:截止时刻所在通道日的**前一天**那张快照 + (前一张快照, 截止时刻] 的入账净额 − 其间已生效商户出金
 *     (复用 D06 的 `windowOurs`,T10e 出金登记已在里面)。
 *
 * ── 对方余额 ────────────────────────────────────────────────────────────────────────
 *   · 加密(「准」版,D-599 Q2)= 国库地址实读(EVM 钉「最新块 − 确认数」那一块,与 D04 同一个钉块;TRON 读此刻)
 *     + 充值地址段取 D04 的应有额(同一对判据按通道聚合:非国库地址上的计入入账 − 非 MISMATCH 归集),表上附当期
 *     D04 覆盖率与覆盖存疑数。国库实读逐币落一张 `ChannelBalanceSnapshot`(`channel` = 本表通道键,`snapshotDate` = 窗口日)。
 *   · 法币 = 当天那张 `ChannelBalanceSnapshot`(D06 拍的,本表不另拍)。
 *
 * ── 边界 ────────────────────────────────────────────────────────────────────────────
 * **不写分录、不动余额 / 订单 / 提现 / 归集**:只写 `ReconBalanceSheet` · `ChannelBalanceSnapshot` · `ReconSourceHealth` /
 * `ReconSourceDaily` · `ReconException`。第三方 key 在 RPC 地址与 TRON 请求头里 —— 本文件的日志、原因摘要、落库 JSON
 * 都**不写报错原文**,只写计数与本库 id。
 */

// ── 链上读取(可注入)───────────────────────────────────────────────────────────────

/**
 * 调节表的链上读取面:钉块与读余额复用 D04 的读取器(同一套 Multicall3 / 节流闸);按哈希看一笔转账有没有上链复用
 * 出款确认那一份 `readPayoutTx`。E2E 注入桩。
 */
export interface SheetChainReader {
  pinBlock: D04ChainReader['pinBlock'];
  balances: D04ChainReader['balances'];
  txState(args: { tenant: Tenant; network: DepositNetwork; txHash: string }): Promise<ChainTxRead>;
}

export function defaultSheetReader(): SheetChainReader {
  const d04 = defaultD04Reader();
  return {
    pinBlock: (a) => d04.pinBlock(a),
    balances: (a) => d04.balances(a),
    txState: ({ tenant, network, txHash }) => readPayoutTx(tenant, network, txHash),
  };
}

export type SheetMode = 'scheduled' | 'recompute';

// ── 我方应有余额(唯一来源)────────────────────────────────────────────────────────

interface PayoutRow { id: string; status: DebitedPayoutStatus; txHash: string | null; net: bigint | null; contract: string | null }

/** 加密通道我方应有余额的全部构成 —— `channelExpectedBalance` 与调节表共用这一份。 */
interface CryptoOursDetail {
  ok: boolean;
  reason: string | null;
  oursMinor: bigint | null;
  /** Σ 计入的入账(本代币)。 */
  depositsMinor: bigint;
  /** Σ 已扣款出款净额(本代币)。 */
  payoutsMinor: bigint;
  /** 本代币的已扣款出款逐笔(在途出要用)。 */
  payouts: PayoutRow[];
  /** 本链归不到代币的入账张数(缺合约且多币 / 缺原始金额)—— 两边同时缺,只作附注。 */
  unattributedDeposits: number;
}

function variantsOf(addresses: readonly string[], family: ChainFamily): string[] {
  const out = new Set<string>();
  for (const a of addresses) {
    out.add(a);
    if (family === 'EVM') out.add(a.toLowerCase());
  }
  return [...out];
}

/** 一行 groupBy 的合约 → 本链登记的哪个代币;空合约只在一链一币时归给它。 */
function tokenOfContract(contract: string | null, tokens: readonly TokenConfig[], family: ChainFamily): TokenConfig | null {
  if (contract && contract.length > 0) {
    const k = contractKey(contract, family);
    return tokens.find((t) => contractKey(t.contract, family) === k) ?? null;
  }
  return tokens.length === 1 ? tokens[0] : null;
}

/**
 * 已扣款出款逐笔取净额:每批这么多张、按 id 游标翻到尽头(少一笔应有余额就错,不许截断)。页大小可注入(E2E ② 用 1 证明
 * 逐页取全);变量形式的 `take` 不在 `scaleGuard` A1 的视野里(规则头部「接受的口子②」),所以不登记 CURSOR_SITES。
 */
const PAYOUT_PAGE = 5_000;

async function cryptoOursDetail(
  tenantId: string, network: DepositNetwork, token: TokenConfig, cutoff: Date, pageSize: number = PAYOUT_PAGE,
): Promise<CryptoOursDetail> {
  const family = familyOf(network) as ChainFamily;
  const tokens = networkConfig(network).tokens;
  const want = contractKey(token.contract, family);

  // 入账:判据与 D04 共用(`countedDepositWhere`),按合约聚合。
  const depRows = await prisma.depositOrder.groupBy({
    by: ['tokenContract'],
    where: { tenantId, method: 'CRYPTO', network, createdAt: { lte: cutoff }, receivedBaseUnits: { not: null }, ...countedDepositWhere() },
    _sum: { receivedBaseUnits: true },
  });
  const missingAmount = await prisma.depositOrder.count({
    where: { tenantId, method: 'CRYPTO', network, createdAt: { lte: cutoff }, receivedBaseUnits: null, ...countedDepositWhere() },
  });
  let depositsMinor = 0n;
  let unattributedDeposits = missingAmount;
  for (const r of depRows) {
    const t = tokenOfContract(r.tokenContract, tokens, family);
    if (!t) { unattributedDeposits++; continue; }
    if (contractKey(t.contract, family) === want) depositsMinor += r._sum.receivedBaseUnits ?? 0n;
  }

  // 出款:已扣款的逐笔(分页),净额与 D02 共用 `withdrawalNetBaseUnits`。
  const payouts: PayoutRow[] = [];
  let payoutsMinor = 0n;
  let unknownNet = 0;
  let unattributedPayouts = 0;
  let cursor: string | undefined;
  for (;;) {
    const rows = await prisma.transaction.findMany({
      where: {
        tenantId, type: 'WITHDRAWAL', network, payoutStatus: { in: [...DEBITED_PAYOUT_STATUSES] }, createdAt: { lte: cutoff },
      },
      orderBy: { id: 'asc' },
      take: pageSize,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, amount: true, metadata: true, payoutTokenContract: true, payoutTokenDecimals: true, payoutStatus: true, txHash: true },
    });
    for (const w of rows) {
      const t = tokenOfContract(w.payoutTokenContract, tokens, family);
      if (!t) { unattributedPayouts++; continue; }
      if (contractKey(t.contract, family) !== want) continue;
      const net = withdrawalNetBaseUnits(w);
      if (net === null) unknownNet++; else payoutsMinor += net;
      payouts.push({ id: w.id, status: w.payoutStatus as DebitedPayoutStatus, txHash: w.txHash, net, contract: w.payoutTokenContract });
    }
    if (rows.length < pageSize) break;
    cursor = rows[rows.length - 1].id;
  }
  const reasons: string[] = [];
  if (unknownNet > 0) reasons.push(`${unknownNet} 笔出款代币精度取不到,净额算不了`);
  if (unattributedPayouts > 0) reasons.push(`本链 ${unattributedPayouts} 笔出款缺代币合约且本链多币,归不到通道`);
  const ok = reasons.length === 0;
  return {
    ok, reason: ok ? null : reasons.join(';'), oursMinor: ok ? depositsMinor - payoutsMinor : null,
    depositsMinor, payoutsMinor, payouts, unattributedDeposits,
  };
}

interface FiatOursDetail {
  ok: boolean;
  reason: string | null;
  oursMinor: bigint | null;
  prev: { snapshotDate: string; takenAt: Date; balanceMinor: bigint; id: string } | null;
  windowNetMinor: bigint | null;
  merchantWithdrawnMinor: bigint | null;
  merchantWithdrawalRefs: string[];
  orderCount: number;
}

async function fiatOursDetail(tenantId: string, adapter: FiatChannelAdapter, cutoff: Date): Promise<FiatOursDetail> {
  const off = adapter.dayCutOffsetMin;
  const prevDay = addChannelDays(channelDayOf(cutoff, off), -1, off);
  const rows = await prisma.channelBalanceSnapshot.findMany({
    where: { tenantId, channel: adapter.channel, snapshotDate: prevDay },
    select: { id: true, snapshotDate: true, takenAt: true, balanceMinor: true },
  });
  const prev = dailySnapshots(rows).get(prevDay) ?? null;
  const empty = { windowNetMinor: null, merchantWithdrawnMinor: null, merchantWithdrawalRefs: [], orderCount: 0 };
  if (!prev) return { ok: false, reason: `缺 ${prevDay} 的余额快照(链式期初取不到)`, oursMinor: null, prev: null, ...empty };
  if (prev.takenAt.getTime() >= cutoff.getTime()) return { ok: false, reason: '上一张快照晚于截止时刻', oursMinor: null, prev, ...empty };
  const w = await windowOurs(tenantId, adapter, prev.takenAt, cutoff); // 复用 D06:入账净额 + 已生效商户出金(T10e)
  if (w.paidUnknownCount > 0 || w.feeUnknownCount > 0) {
    return {
      ok: false, reason: `窗口内 ${w.paidUnknownCount + w.feeUnknownCount} 笔入账单实付或手续费未知`, oursMinor: null, prev,
      windowNetMinor: null, merchantWithdrawnMinor: w.merchantWithdrawnMinor, merchantWithdrawalRefs: w.merchantWithdrawalRefs, orderCount: w.count,
    };
  }
  return {
    ok: true, reason: null, oursMinor: prev.balanceMinor + w.netMinor - w.merchantWithdrawnMinor, prev,
    windowNetMinor: w.netMinor, merchantWithdrawnMinor: w.merchantWithdrawnMinor, merchantWithdrawalRefs: w.merchantWithdrawalRefs, orderCount: w.count,
  };
}

/**
 * **我方应有余额 —— 唯一来源**(卡 §1 第 4 条)。D22「应有余额」= 调节表「我方余额」= 本函数同一个值;
 * T21 期初分录将来也调它(PRD 第 97 行「两版必须用同一个聚合函数算期初」)。取不到 → `ok: false` + 原因,不当 0。
 */
export async function channelExpectedBalance(
  tenantId: string, channelKey: string, cutoff: Date,
  /** 只给 E2E:出款分页的页大小(默认 5000),用小页证明逐页取全、不漏行。 */
  opts: { payoutPageSize?: number } = {},
): Promise<{ ok: true; oursMinor: bigint } | { ok: false; reason: string }> {
  const ref = parseChannelKey(channelKey);
  if (!ref) throw new BalanceSheetSpecError(`认不出的通道键:${channelKey}`);
  if (ref.family === 'fiat') {
    const adapter = fiatAdapterOf(ref.channel);
    if (!adapter) return { ok: false, reason: `法币通道 ${ref.channel} 没有接入对账适配器` };
    const d = await fiatOursDetail(tenantId, adapter, cutoff);
    return d.ok && d.oursMinor !== null ? { ok: true, oursMinor: d.oursMinor } : { ok: false, reason: d.reason ?? '取不到' };
  }
  const network = ref.network as DepositNetwork;
  const token = networkConfig(network).tokens.find((t) => cryptoChannelKey(network, t.contract, familyOf(network) as ChainFamily) === channelKey);
  if (!token) return { ok: false, reason: `通道 ${channelKey} 的代币不在链登记表里` };
  const d = await cryptoOursDetail(tenantId, network, token, cutoff, opts.payoutPageSize);
  return d.ok && d.oursMinor !== null ? { ok: true, oursMinor: d.oursMinor } : { ok: false, reason: d.reason ?? '取不到' };
}

// ── 已确认不追回累计 · 差错单调节项 ─────────────────────────────────────────────────

const EXCEPTION_SELECT = {
  id: true, dimension: true, kind: true, dedupeKey: true, windowDay: true, orderId: true, withdrawalId: true,
  oursSnapshot: true, theirsSnapshot: true, diffMinor: true, diffUnit: true, unrecoveredMinor: true,
} as const;

async function attributionLookups(tenantId: string, rows: readonly ExceptionRowForSheet[]): Promise<AttributionLookups> {
  const wIds = [...new Set(rows.map((r) => r.withdrawalId).filter((x): x is string => !!x))];
  const oIds = [...new Set(rows.map((r) => r.orderId).filter((x): x is string => !!x))];
  const [ws, os] = await Promise.all([
    wIds.length ? prisma.transaction.findMany({ where: { tenantId, id: { in: wIds } }, select: { id: true, network: true, payoutTokenContract: true } }) : [],
    oIds.length ? prisma.depositOrder.findMany({ where: { tenantId, id: { in: oIds } }, select: { id: true, method: true, network: true, tokenContract: true, channel: true } }) : [],
  ]);
  return {
    withdrawals: new Map(ws.map((w) => [w.id, { network: w.network, payoutTokenContract: w.payoutTokenContract }])),
    orders: new Map(os.map((o) => [o.id, { method: o.method, network: o.network, tokenContract: o.tokenContract, channel: o.channel }])),
    networkInfo: (network) => {
      if (!isNetworkAllowed(network as DepositNetwork)) return null;
      try {
        const cfg = networkConfig(network as DepositNetwork);
        if (cfg.family !== 'EVM' && cfg.family !== 'TRON') return null;
        return { family: cfg.family, contracts: cfg.tokens.map((t) => t.contract) };
      } catch { return null; }
    },
  };
}

export interface ChannelExceptionsBucket {
  open: ExceptionRowForSheet[];
  unrecovered: ExceptionRowForSheet[];
}

/**
 * 本租户与通道有关的差错单,按通道归好:未结的(已知未结差错)+ 以「确认不追回」关单的(已确认不追回累计)。
 * 解析不出通道的单进 `unknown`(每张表附注「未知通道」一项,单列不入式)。`recon_unbalanced` 自己不进。
 * `windowDayOf`:法币链式只看某一天的单(按通道键给那一天;返回 `null` = 不按天筛)。
 */
export async function exceptionsByChannel(tenantId: string): Promise<{ byChannel: Map<string, ChannelExceptionsBucket>; unknown: { row: ExceptionRowForSheet; reason: string }[] }> {
  const [openRows, closedRows] = await Promise.all([
    prisma.reconException.findMany({
      where: { tenantId, status: { in: [...UNCLOSED_RECON_EXCEPTION_STATUSES] }, kind: { not: 'recon_unbalanced' } },
      select: EXCEPTION_SELECT,
    }),
    // 已确认不追回累计(PRD §4.7):以「确认不追回」关单、写了不追回金额的单。
    prisma.reconException.findMany({
      where: { tenantId, status: 'CLOSED', closeReason: 'CONFIRMED_UNRECOVERABLE', unrecoveredMinor: { not: null }, kind: { not: 'recon_unbalanced' } },
      select: EXCEPTION_SELECT,
    }),
  ]);
  const lk = await attributionLookups(tenantId, [...openRows, ...closedRows]);
  const byChannel = new Map<string, ChannelExceptionsBucket>();
  const unknown: { row: ExceptionRowForSheet; reason: string }[] = [];
  const put = (row: ExceptionRowForSheet, which: keyof ChannelExceptionsBucket) => {
    const a = attributeException(row, lk);
    if (a.kind === 'not_channel') return;
    if (a.kind === 'unknown') { unknown.push({ row, reason: a.reason }); return; }
    let b = byChannel.get(a.channelKey);
    if (!b) { b = { open: [], unrecovered: [] }; byChannel.set(a.channelKey, b); }
    b[which].push(row);
  };
  for (const r of openRows) put(r, 'open');
  for (const r of closedRows) put(r, 'unrecovered');
  return { byChannel, unknown };
}

/**
 * **已确认不追回累计**(卡 §1 第 6 条「新写累计函数,逐项可点开」):某租户某通道以「确认不追回」关单的差错单,
 * 按原单细类方向折成带符号的数(纯层 `unrecoveredContribution`)逐项列出并合计。`windowDay` 给了只算那一天的单(法币链式)。
 * 折不进式的(附注细类 / 金额取自快照的细类 / 单位对不上)列在 `excluded`,不进合计。
 */
export async function confirmedUnrecoverableTotal(
  tenantId: string, channelKey: string, unit: string, opts: { windowDay?: string } = {},
): Promise<{ totalMinor: bigint; rows: { id: string; contributionMinor: bigint }[]; excluded: string[] }> {
  const { byChannel } = await exceptionsByChannel(tenantId);
  return sumUnrecovered(byChannel.get(channelKey)?.unrecovered ?? [], unit, opts.windowDay);
}

function sumUnrecovered(rows: readonly ExceptionRowForSheet[], unit: string, windowDay?: string) {
  let totalMinor = 0n;
  const out: { id: string; contributionMinor: bigint }[] = [];
  const excluded: string[] = [];
  for (const r of rows) {
    if (windowDay !== undefined && r.windowDay !== windowDay) continue;
    const c = unrecoveredContribution(r, unit);
    if (c === null) { excluded.push(r.id); continue; }
    totalMinor += c;
    out.push({ id: r.id, contributionMinor: c });
  }
  return { totalMinor, rows: out, excluded };
}

/** 未结差错 → 调节项(方向表)。`coveredIds`:已在别的调节项里计入的提现单(在途出),对应差错单只作附注。 */
function addExceptionItems(
  b: SheetItemsBuilder, rows: readonly ExceptionRowForSheet[], unit: string, coveredWithdrawalIds: ReadonlySet<string>, windowDay?: string,
): void {
  for (const r of rows) {
    if (windowDay !== undefined && r.windowDay !== windowDay) continue;
    const found = directionRuleOfException(r.dimension, r.kind);
    const ref = { type: 'exception' as const, id: r.id };
    if (!found) { b.add('unregistered_kind', null, ref); continue; } // 方向没登记 → 整表核不了(fail-closed)
    if (found.rule.coveredBy) continue; // 已由另一类调节项计入(不明来款 → T12a 汇总)
    if (found.rule.direction !== 'note' && r.withdrawalId && coveredWithdrawalIds.has(r.withdrawalId)) {
      b.add('covered_by_in_transit', exceptionAmount(r, found.rule, unit), ref);
      continue;
    }
    // 附注项没有入式金额,展示用单上的差额(取不到只计数,不影响结论)。
    b.add(found.key, found.rule.amountFrom ? exceptionAmount(r, found.rule, unit) : r.diffMinor, ref);
  }
}

// ── 落库 + 建单 ───────────────────────────────────────────────────────────────────

export interface SheetWriteInput {
  tenantId: string;
  channelKey: string;
  windowDate: string;
  mode: SheetMode;
  cutoffAt: Date | null;
  blockNumber: bigint | null;
  unit: string;
  decimals: number | null;
  oursMinor: bigint | null;
  oursReason: string | null;
  theirsMinor: bigint | null;
  theirsReason: string | null;
  items: SheetItem[];
  coverageJson: Prisma.InputJsonValue | null;
}

export interface SheetWriteResult {
  status: 'written' | 'skipped_exists';
  sheetId: string | null;
  outcome: SheetJudgement['outcome'] | null;
  builtException: boolean;
  reason: string | null;
}

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}

/**
 * 判定 + 落一行 + (不平时)建 / 复现 `recon_unbalanced`,同一事务、按 (租户, 通道) 加事务级 advisory lock:
 * · **定时轮只生效一次**:锁内再查一次这一天有没有行,有就放弃本次结果(`skipped_exists`)—— 两轮并发(定时撞重算)只落一行;
 * · **期初只定一次**:锁内读起算日那一行;没有才由本次写 `openingMinor`(同一通道两天并发也只会有一个起算日);
 * · 差错单去重键 `(租户, <维度>:recon_unbalanced:<通道>:<日>)` 唯一,每通道每日至多一张,再不平 = 复现。
 */
async function writeSheet(input: SheetWriteInput): Promise<SheetWriteResult> {
  const dimension = sheetDimensionOf(input.channelKey);
  const isCrypto = dimension === 'D22';
  const lockKey = `recon-sheet:${input.tenantId}:${input.channelKey}`;
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
        if (input.mode === 'scheduled') {
          const exists = await tx.reconBalanceSheet.findFirst({
            where: { tenantId: input.tenantId, channelKey: input.channelKey, windowDate: input.windowDate }, select: { id: true },
          });
          if (exists) return { status: 'skipped_exists' as const, sheetId: exists.id, outcome: null, builtException: false, reason: null };
        }
        let anchorOpening: bigint | null | undefined;
        if (isCrypto) {
          const anchor = await findAnchorSheet(tx, input.tenantId, input.channelKey);
          anchorOpening = anchor?.openingMinor ?? null;
        }
        const j = judgeSheet({
          channelKey: input.channelKey, oursMinor: input.oursMinor, oursUnknownReason: input.oursReason,
          theirsMinor: input.theirsMinor, theirsUnknownReason: input.theirsReason, items: input.items, anchorOpening,
        });
        const row = await tx.reconBalanceSheet.create({
          data: {
            tenantId: input.tenantId, channelKey: input.channelKey, windowDate: input.windowDate,
            cutoffAt: input.cutoffAt, blockNumber: input.blockNumber, unit: input.unit, decimals: input.decimals,
            oursMinor: input.oursMinor, theirsMinor: input.theirsMinor, openingMinor: j.openingToWrite,
            itemsJson: itemsToJson(j.items) as unknown as Prisma.InputJsonValue,
            outcome: j.outcome, unresolvedReason: j.unresolvedReason,
            ...(input.coverageJson !== null ? { coverageJson: input.coverageJson } : {}),
          },
        });
        let builtException = false;
        if (j.outcome === 'UNBALANCED' && j.adjustedMinor !== null && input.theirsMinor !== null) {
          // 差额约定(`OpenOrRecurInput.diffMinor`):正 = 我方账上比对方多 → 调节后我方 − 对方。
          const diffMinor = j.adjustedMinor - input.theirsMinor;
          const diffUsd = isCrypto && input.decimals !== null
            ? (diffMinor < 0n ? -usdCentsFromBaseUnits(-diffMinor, input.decimals) : usdCentsFromBaseUnits(diffMinor, input.decimals))
            : null;
          const res = await openOrRecur({
            tenantId: input.tenantId, source: 'SYSTEM', dimension, kind: reconExceptionKind('recon_unbalanced'),
            dedupeKey: reconUnbalancedDedupeKey(input.channelKey, input.windowDate),
            oursSnapshot: { sheetId: row.id, channelKey: input.channelKey, oursMinor: input.oursMinor?.toString() ?? null, adjustedOursMinor: j.adjustedMinor.toString(), unit: input.unit },
            theirsSnapshot: {
              sheetId: row.id, theirsMinor: input.theirsMinor.toString(), cutoffAt: input.cutoffAt?.toISOString() ?? null,
              blockNumber: input.blockNumber?.toString() ?? null, detectedByLabel: dimension === 'D22' ? 'D22 准调节表' : 'D23 准调节表',
            },
            diffMinor, diffUsdCents: diffUsd, diffUnit: input.unit, windowDay: input.windowDate,
            actor: null, actorLabel: `系统(${dimension} 准调节表)`, tx,
          });
          builtException = res.created;
        }
        return { status: 'written' as const, sheetId: row.id, outcome: j.outcome, builtException, reason: j.unresolvedReason };
      });
    } catch (e) {
      // 另一轮同时首次建同一张单撞唯一约束 / 乐观锁:整个事务回滚,重来一次会读到已有的单、走复现。
      if (attempt < 2 && (isUniqueViolation(e) || e instanceof ReconExceptionConflictError)) continue;
      throw e;
    }
  }
}

async function recordSheetSignal(tenantId: string, channelKey: string, r: SheetWriteResult, now: Date): Promise<void> {
  if (r.status !== 'written') return;
  // 核不了 → 数据源健康记一次非 ok(带原因);算得出(平 / 不平)→ ok。**不静默**(卡 §1 第 8 条)。
  await recordSourceAttempt({
    tenantId, sourceKey: sheetSourceKey(channelKey), outcome: r.outcome === 'UNRESOLVABLE' ? 'unresolvable' : 'ok', now,
    detail: r.outcome === 'UNRESOLVABLE' ? `调节表核不了:${r.reason ?? ''}` : null,
  });
}

// ── 加密:一个 (租户, 网络) 一轮 ────────────────────────────────────────────────────

export interface ChannelSheetOutcome {
  channelKey: string;
  windowDate: string;
  status: SheetWriteResult['status'];
  outcome: SheetJudgement['outcome'] | null;
  sheetId: string | null;
  builtException: boolean;
  reason: string | null;
}

/**
 * 一个 (租户, 网络, 窗口日) 算一轮:钉一次块、读一次国库、逐代币出一张表。`tokens` 不传 = 本链登记的全部代币。
 * 定时轮与「差错处置后重算」都调它;第③段「重核这一天」也调它(`mode: 'recompute'`)。
 */
export async function runCryptoSheetsForNetwork(
  tenant: Tenant, network: DepositNetwork, windowDate: string,
  opts: { mode?: SheetMode; reader?: SheetChainReader; clock?: () => Date; tokens?: readonly TokenConfig[] } = {},
): Promise<ChannelSheetOutcome[]> {
  const family = familyOf(network);
  if (family !== 'EVM' && family !== 'TRON') throw new BalanceSheetSpecError(`${network} 不是调节表覆盖的链族`);
  const fam = family as ChainFamily;
  const mode = opts.mode ?? 'scheduled';
  const reader = opts.reader ?? defaultSheetReader();
  const clock = opts.clock ?? (() => new Date());
  const cfg = networkConfig(network);
  const tokens = opts.tokens ?? cfg.tokens;
  const rpcUrl = tenantRpcUrl(tenant, network) ?? cfg.rpcUrl ?? null; // 与 D04 / 偿付同一个取法
  const tronApiKey = tenantTronApiKey(tenant);
  const treasuryRaw = treasuryAddressSet(tenant);
  const treasury = fam === 'EVM' ? treasuryRaw.evm : treasuryRaw.tron;
  const treasuryVariants = variantsOf(treasury, fam);
  const treasuryKeys = new Set(treasury.map((a) => addressKey(a, fam)));

  // ── 截止时刻 = 对方余额的取数时刻 ──
  let cutoffAt: Date | null = null;
  let blockNumber: bigint | null = null;
  let blockTag: number | null = null;
  let theirsFailReason: string | null = null;
  if (fam === 'EVM') {
    try {
      const pin = await reader.pinBlock({ network, rpcUrl });
      cutoffAt = new Date(pin.timestampMs); blockNumber = BigInt(pin.number); blockTag = pin.number;
    } catch { theirsFailReason = '取块号失败,这一轮没有截止时刻'; }
  } else {
    cutoffAt = clock(); // TRON 不能指定块:截止 = 读余额那一刻(不加 D04 的 10 分钟缓冲,见 flows-recon「余额调节表」偏离说明)
  }

  // ── 国库实读(逐地址 × 逐代币,一次读完)──
  const treasuryByToken = new Map<string, { sum: bigint; perAddress: { address: string; balance: string }[] } | null>();
  if (cutoffAt && treasury.length === 0) theirsFailReason = '本租户没有登记这条链的国库地址,读不了对方余额';
  if (cutoffAt && treasury.length > 0) {
    const items = treasury.flatMap((a) => tokens.map((t) => ({ address: a, tokenContract: t.contract })));
    let rs: Awaited<ReturnType<SheetChainReader['balances']>>;
    try { rs = await reader.balances({ network, rpcUrl, tronApiKey, blockTag, items }); } catch { rs = []; }
    if (!Array.isArray(rs) || rs.length !== items.length) rs = items.map(() => ({ ok: false as const }));
    tokens.forEach((t, ti) => {
      let sum = 0n; let failed = 0; const perAddress: { address: string; balance: string }[] = [];
      treasury.forEach((a, ai) => {
        const r = rs[ai * tokens.length + ti];
        if (!r.ok) { failed++; return; }
        sum += r.value; perAddress.push({ address: a, balance: r.value.toString() });
      });
      treasuryByToken.set(contractKey(t.contract, fam), failed > 0 ? null : { sum, perAddress });
    });
  }

  // ── 本租户差错单(按通道归好)与不明来款汇总:一轮取一次,各代币共用 ──
  const [{ byChannel, unknown }, inflowBuckets, inflowRows] = await Promise.all([
    exceptionsByChannel(tenant.id),
    unidentifiedInflowSummary([tenant.id]), // T12a 给 T15 的只读汇总:金额与张数只从这里来
    prisma.reconException.findMany({ // 只取 id 供调节项链接(金额不在这里算)
      where: { tenantId: tenant.id, dimension: 'D01', kind: 'unidentified_inflow', status: { in: [...UNCLOSED_RECON_EXCEPTION_STATUSES] } },
      select: { id: true, tenantId: true, dedupeKey: true, theirsSnapshot: true, diffMinor: true, diffUsdCents: true, diffUnit: true, parkedSince: true },
    }),
  ]);
  const d04 = await latestRun(tenant.id, `D04:${network}`, windowDate) ?? await latestRunAnyWindow(tenant.id, `D04:${network}`);
  const txStateCache = new Map<string, Promise<ChainTxRead>>();
  const txState = (txHash: string) => {
    const k = txHash.toLowerCase();
    if (!txStateCache.has(k)) txStateCache.set(k, reader.txState({ tenant, network, txHash }).catch(() => ({ kind: 'unknown' as const, why: '读取失败' })));
    return txStateCache.get(k)!;
  };

  const out: ChannelSheetOutcome[] = [];
  for (const token of tokens) {
    const channelKey = cryptoChannelKey(network, token.contract, fam);
    const ck = contractKey(token.contract, fam);
    const b = new SheetItemsBuilder();
    let oursMinor: bigint | null = null;
    let oursReason: string | null = null;
    let theirsMinor: bigint | null = null;
    let theirsReason: string | null = theirsFailReason;
    let coverage: Prisma.InputJsonValue | null = null;

    if (cutoffAt) {
      const ours = await cryptoOursDetail(tenant.id, network, token, cutoffAt); // 与 channelExpectedBalance 同一个函数
      oursMinor = ours.oursMinor; oursReason = ours.reason;
      if (ours.unattributedDeposits > 0) b.addTotal('unattributed_records', 0n, ours.unattributedDeposits, ours.unattributedDeposits, []);

      // 在途出:已扣款、截止时还没上链的出款。
      const inTransitOutIds = new Set<string>();
      for (const p of ours.payouts) {
        const phase = payoutChainPhase(p.status);
        if (phase === 'on_chain') continue;
        let inc: 'included' | 'not_included' | 'unknown' = 'not_included';
        if (phase === 'check') inc = p.txHash ? inclusionAtCutoff(fam, await txState(p.txHash), cfg.confirmations) : 'unknown';
        if (inc === 'included') continue;
        inTransitOutIds.add(p.id);
        b.add('in_transit_out', inc === 'unknown' ? null : p.net, { type: 'withdrawal', id: p.id });
      }

      // 充值地址段(D04 应有额,同一对判据按通道聚合)+ 归集在途 + 已到国库待入账。
      const [depAll, depTreasury, sweepAgg, pendingSweeps, confirming] = await Promise.all([
        prisma.depositOrder.groupBy({
          by: ['tokenContract'],
          where: { tenantId: tenant.id, method: 'CRYPTO', network, createdAt: { lte: cutoffAt }, receivedBaseUnits: { not: null }, ...countedDepositWhere() },
          _sum: { receivedBaseUnits: true },
        }),
        treasuryVariants.length ? prisma.depositOrder.groupBy({
          by: ['tokenContract'],
          where: { tenantId: tenant.id, method: 'CRYPTO', network, createdAt: { lte: cutoffAt }, receivedBaseUnits: { not: null }, address: { in: treasuryVariants }, ...countedDepositWhere() },
          _sum: { receivedBaseUnits: true },
        }) : Promise.resolve([]),
        prisma.sweepRecord.groupBy({
          by: ['tokenContract'],
          where: { tenantId: tenant.id, network, createdAt: { lte: cutoffAt }, ...(treasuryVariants.length ? { fromAddress: { notIn: treasuryVariants } } : {}), ...countedSweepWhere() },
          _sum: { baseUnits: true },
        }),
        prisma.sweepRecord.findMany({
          where: { tenantId: tenant.id, network, createdAt: { lte: cutoffAt }, status: 'PENDING', ...(treasuryVariants.length ? { fromAddress: { notIn: treasuryVariants } } : {}) },
          select: { id: true, status: true, txHash: true, baseUnits: true, tokenContract: true },
        }),
        prisma.depositOrder.findMany({
          where: { tenantId: tenant.id, method: 'CRYPTO', network, status: 'CONFIRMING', createdAt: { lte: cutoffAt } },
          select: { id: true, address: true, tokenContract: true, receivedBaseUnits: true },
        }),
      ]);
      const sumFor = (rows: readonly { tokenContract: string | null; _sum: { receivedBaseUnits?: bigint | null; baseUnits?: bigint | null } }[]) => {
        let s = 0n;
        for (const r of rows) {
          const t = tokenOfContract(r.tokenContract, cfg.tokens, fam);
          if (t && contractKey(t.contract, fam) === ck) s += r._sum.receivedBaseUnits ?? r._sum.baseUnits ?? 0n;
        }
        return s;
      };
      const depositSegment = sumFor(depAll) - sumFor(depTreasury) - sumFor(sweepAgg);
      for (const s of pendingSweeps) {
        const t = tokenOfContract(s.tokenContract, cfg.tokens, fam);
        if (!t || contractKey(t.contract, fam) !== ck) continue;
        if (sweepChainPhase(s.status) === 'on_chain') continue;
        const inc = inclusionAtCutoff(fam, await txState(s.txHash), cfg.confirmations);
        if (inc === 'included') continue;
        b.add('sweep_in_transit', inc === 'unknown' ? null : s.baseUnits, { type: 'sweep', id: s.id });
      }
      for (const o of confirming) {
        const t = tokenOfContract(o.tokenContract, cfg.tokens, fam);
        if (!t || contractKey(t.contract, fam) !== ck) continue;
        const toTreasury = !!o.address && treasuryKeys.has(addressKey(o.address, fam));
        b.add(toTreasury ? 'in_transit_in_treasury' : 'deposit_side_pending', o.receivedBaseUnits, { type: 'order', id: o.id });
      }

      // 不明来款(T12a 汇总;按代币符号归到本通道)。归不到本链任何一个代币的桶 → 「未知通道」附注。
      const bucketOf = (r: (typeof inflowRows)[number]) => summarizeUnidentifiedInflows([r])[0];
      for (const bk of inflowBuckets) {
        const refsOf = (parked: boolean | null) => inflowRows
          .filter((r) => parked === null || (r.parkedSince !== null) === parked)
          .filter((r) => { const s = bucketOf(r); return !!s && s.network === bk.network && s.token === bk.token; })
          .map((r) => ({ type: 'exception' as const, id: r.id }));
        if (bk.network === 'UNKNOWN' || (bk.network === network && !cfg.tokens.some((t) => t.symbol === bk.token))) {
          const n = bk.openCount + bk.parkedCount;
          b.addTotal('unknown_channel', 0n, n, n, refsOf(null));
          continue;
        }
        if (bk.network !== network || bk.token !== token.symbol) continue;
        b.addTotal('in_transit_in_unidentified', bk.openMinor, bk.openCount, bk.amountMissingCount, refsOf(false));
        b.addTotal('in_transit_in_unidentified_parked', bk.parkedMinor, bk.parkedCount, 0, refsOf(true));
      }

      // 已知未结差错 + 已确认不追回累计。
      const bucket = byChannel.get(channelKey);
      if (bucket) {
        addExceptionItems(b, bucket.open, token.symbol, inTransitOutIds);
        const un = sumUnrecovered(bucket.unrecovered, token.symbol);
        if (un.rows.length > 0) b.addTotal('unrecovered', un.totalMinor, un.rows.length, 0, un.rows.map((r) => ({ type: 'exception' as const, id: r.id })));
      }

      const tr = treasuryByToken.get(ck);
      if (!theirsFailReason) {
        if (tr) {
          theirsMinor = tr.sum + depositSegment;
          await recordBalanceSnapshot({
            tenantId: tenant.id, channel: channelKey, snapshotDate: windowDate, balanceMinor: tr.sum, currency: token.symbol,
            raw: { source: 'treasury_read', blockNumber: blockNumber?.toString() ?? null, readAt: cutoffAt.toISOString(), perAddress: tr.perAddress },
            takenAt: cutoffAt,
          });
        } else {
          theirsReason = '国库地址余额读取失败';
        }
      }
      coverage = {
        treasuryMinor: tr ? tr.sum.toString() : null, depositSegmentMinor: depositSegment.toString(),
        d04RunId: d04?.id ?? null, d04WindowDate: d04?.windowDate ?? null,
        scannedCount: d04?.scannedCount ?? null, expectedCount: d04?.expectedCount ?? null, coverageDoubtCount: d04?.pendingCount ?? null,
      };
    } else {
      oursReason = '截止时刻不存在(对方余额没取到)';
    }
    for (const u of unknown) b.add('unknown_channel', null, { type: 'exception', id: u.row.id });

    const r = await writeSheet({
      tenantId: tenant.id, channelKey, windowDate, mode, cutoffAt, blockNumber, unit: token.symbol, decimals: token.decimals,
      oursMinor, oursReason, theirsMinor, theirsReason, items: b.build(), coverageJson: coverage,
    });
    await recordSheetSignal(tenant.id, channelKey, r, clock());
    out.push({ channelKey, windowDate, status: r.status, outcome: r.outcome, sheetId: r.sheetId, builtException: r.builtException, reason: r.reason });
  }
  return out;
}

// ── 法币:一个 (租户, 通道, 通道日) ─────────────────────────────────────────────────

/**
 * 法币链式调节表:对方 = 当天快照;我方 = 前一天快照 + 其间入账净额 − 已生效出金(同 {@link channelExpectedBalance});
 * 调节项只看本窗口(前一天那个通道日)的差错单与待生效出金登记 —— 更早的差异已经含在前一张快照里。
 */
export async function runFiatSheet(
  tenant: Tenant, adapter: FiatChannelAdapter, windowDate: string, opts: { mode?: SheetMode; clock?: () => Date } = {},
): Promise<ChannelSheetOutcome> {
  const mode = opts.mode ?? 'scheduled';
  const clock = opts.clock ?? (() => new Date());
  const channelKey = fiatChannelKey(adapter.channel);
  const off = adapter.dayCutOffsetMin;
  const prevDay = addChannelDays(windowDate, -1, off);
  const snaps = dailySnapshots(await prisma.channelBalanceSnapshot.findMany({
    where: { tenantId: tenant.id, channel: adapter.channel, snapshotDate: windowDate },
    select: { id: true, snapshotDate: true, takenAt: true, balanceMinor: true, currency: true },
  }));
  const cur = snaps.get(windowDate) ?? null;
  const b = new SheetItemsBuilder();
  let oursMinor: bigint | null = null;
  let oursReason: string | null = null;
  let theirsMinor: bigint | null = null;
  let theirsReason: string | null = null;
  let cutoffAt: Date | null = null;
  if (!cur) {
    theirsReason = `缺 ${windowDate} 的余额快照`;
    oursReason = '截止时刻不存在(当天没有快照)';
  } else if (cur.currency !== adapter.currency) {
    theirsReason = `快照币种 ${cur.currency} 与通道币种 ${adapter.currency} 不符`;
    oursReason = '截止时刻不存在(快照不可用)';
  } else {
    cutoffAt = cur.takenAt;
    theirsMinor = cur.balanceMinor;
    const ours = await fiatOursDetail(tenant.id, adapter, cutoffAt); // 与 channelExpectedBalance 同一个函数
    oursMinor = ours.oursMinor; oursReason = ours.reason;
    if (ours.prev) {
      const pending = await prisma.merchantWithdrawalRegistration.findMany({
        where: { tenantId: tenant.id, channel: adapter.channel, currency: adapter.currency, status: 'PENDING', withdrawnAt: { gt: ours.prev.takenAt, lte: cutoffAt } },
        select: { id: true, amountMinor: true },
      });
      for (const p of pending) b.add('fiat_withdrawal_pending', p.amountMinor, { type: 'merchant_withdrawal', id: p.id });
    }
    const { byChannel, unknown } = await exceptionsByChannel(tenant.id);
    const bucket = byChannel.get(channelKey);
    if (bucket) {
      addExceptionItems(b, bucket.open, adapter.currency, new Set(), prevDay);
      const un = sumUnrecovered(bucket.unrecovered, adapter.currency, prevDay);
      if (un.rows.length > 0) b.addTotal('unrecovered', un.totalMinor, un.rows.length, 0, un.rows.map((r) => ({ type: 'exception' as const, id: r.id })));
    }
    for (const u of unknown) b.add('unknown_channel', null, { type: 'exception', id: u.row.id });
  }
  const r = await writeSheet({
    tenantId: tenant.id, channelKey, windowDate, mode, cutoffAt, blockNumber: null, unit: adapter.currency, decimals: null,
    oursMinor, oursReason, theirsMinor, theirsReason, items: b.build(), coverageJson: null,
  });
  await recordSheetSignal(tenant.id, channelKey, r, clock());
  return { channelKey, windowDate, status: r.status, outcome: r.outcome, sheetId: r.sheetId, builtException: r.builtException, reason: r.reason };
}

// ── 调度本体 ──────────────────────────────────────────────────────────────────────

export interface ReconBalanceSheetSweepEntry extends ChannelSheetOutcome { tenantId: string }

export interface ReconBalanceSheetSweepSummary extends SweepFailures {
  ranAt: string;
  entries: ReconBalanceSheetSweepEntry[];
  written: number;
  unbalanced: number;
  /** 核不了的表张数 —— > 0 进调度降级黄灯(`cronDegraded.ts`),不许静默。 */
  unresolvable: number;
  /** 首张核不了的表:通道 · 日期 · 原因(不含地址与 key)。 */
  firstUnresolvable: string | null;
  builtExceptions: number;
  recomputed: number;
}

/** 本租户最近一次「差错单 / 出金登记有变动」的时刻 —— 晚于某张不平表 = 有人处置过,该重算了。 */
async function lastHandledAt(tenantId: string): Promise<number> {
  const [e, m] = await Promise.all([
    prisma.reconException.aggregate({ where: { tenantId, kind: { not: 'recon_unbalanced' } }, _max: { updatedAt: true } }),
    prisma.merchantWithdrawalRegistration.aggregate({ where: { tenantId }, _max: { createdAt: true, confirmedAt: true } }),
  ]);
  return Math.max(e._max.updatedAt?.getTime() ?? 0, m._max.createdAt?.getTime() ?? 0, m._max.confirmedAt?.getTime() ?? 0);
}

/**
 * 每小时一轮:
 * ① 加密 —— 窗口日 = 租户日(now − 25 小时)(与 D04 同一个窗口);当天 D04 结论出了才算(最多等到窗口日结束后 12 小时,
 *    等不到就照算、覆盖说明附最近一次 D04 并写明是哪天的);每 (租户, 通道, 窗口日) 定时轮只落一行。
 * ② 法币 —— 通道日「昨天 / 今天」:当天快照在了就算;快照到当天结束都没拍成 → 照算(核不了:缺快照)。
 * ③ 差错处置后重算 —— 本租户有未关闭的 `recon_unbalanced`,且那之后差错单 / 出金登记有变动 → 对那一天重算一行
 *    (新的截止时刻);平了由自愈巡检关单(D-503)。
 *
 * `onlyTenantIds`:**只 E2E 用**(L-189),不加会在共享测试库上扫到别的会话的租户。生产调用不传。
 */
export async function runReconBalanceSheetSweep(
  now = new Date(),
  opts: { onlyTenantIds?: string[]; reader?: SheetChainReader; clock?: () => Date } = {},
): Promise<ReconBalanceSheetSweepSummary> {
  const entries: ReconBalanceSheetSweepEntry[] = [];
  const fail = failureNoter();
  let recomputed = 0;
  const tenants = await prisma.tenant.findMany({
    where: { status: 'ACTIVE', ...(opts.onlyTenantIds ? { id: { in: opts.onlyTenantIds } } : {}) },
    orderBy: { id: 'asc' },
  });
  const push = (tenantId: string, xs: ChannelSheetOutcome[]) => { for (const x of xs) entries.push({ tenantId, ...x }); };
  for (const tenant of tenants) {
    try {
      const tz = await reportTzOf(tenant.id);
      // ① 加密
      const windowDate = tenantDayStr(new Date(now.getTime() - CRYPTO_SHEET_LAG_MS), tz);
      const dayEnd = dayWindowBounds(windowDate, tz).end.getTime();
      const fundedNets = (await fundedDepositTargets(tenant.id)).map((r) => r.network);
      const networks = [...new Set<DepositNetwork>([...liveNetworks(tenant), ...fundedNets])]
        .filter((n) => isNetworkAllowed(n) && (familyOf(n) === 'EVM' || familyOf(n) === 'TRON'));
      for (const network of networks) {
        try {
          const fam = familyOf(network) as ChainFamily;
          const todo: TokenConfig[] = [];
          for (const t of networkConfig(network).tokens) {
            const has = await prisma.reconBalanceSheet.findFirst({ where: { tenantId: tenant.id, channelKey: cryptoChannelKey(network, t.contract, fam), windowDate }, select: { id: true } });
            if (!has) todo.push(t);
          }
          if (todo.length === 0) continue;
          const d04Done = await prisma.reconRun.findFirst({ where: { tenantId: tenant.id, dimension: `D04:${network}`, windowDate }, select: { id: true } });
          if (!d04Done && now.getTime() < dayEnd + CRYPTO_SHEET_WAIT_D04_MS) continue; // 等当天 D04 结论
          push(tenant.id, await runCryptoSheetsForNetwork(tenant, network, windowDate, { mode: 'scheduled', reader: opts.reader, clock: opts.clock, tokens: todo }));
        } catch (e) {
          fail.noteItem(e); // 没写表,下一个小时自然重试
        }
      }
      // ② 法币
      for (const adapter of FIAT_CHANNEL_ADAPTERS) {
        if (!fiatBalanceReconReady(adapter.channel)) continue;
        const used = await prisma.depositOrder.findFirst({ where: { tenantId: tenant.id, method: 'FIAT', channel: adapter.channel }, select: { id: true } });
        if (!used) continue;
        const today = channelDayOf(now, adapter.dayCutOffsetMin);
        for (const d of [addChannelDays(today, -1, adapter.dayCutOffsetMin), today]) {
          try {
            const has = await prisma.reconBalanceSheet.findFirst({ where: { tenantId: tenant.id, channelKey: fiatChannelKey(adapter.channel), windowDate: d }, select: { id: true } });
            if (has) continue;
            const snap = await prisma.channelBalanceSnapshot.findFirst({ where: { tenantId: tenant.id, channel: adapter.channel, snapshotDate: d }, select: { id: true } });
            if (!snap && d >= today) continue; // 今天的快照还能拍,先等
            push(tenant.id, [await runFiatSheet(tenant, adapter, d, { mode: 'scheduled', clock: opts.clock })]);
          } catch (e) {
            fail.noteItem(e);
          }
        }
      }
      // ③ 差错处置后重算
      const openUnbalanced = await prisma.reconException.findMany({
        where: { tenantId: tenant.id, kind: 'recon_unbalanced', status: { in: [...UNCLOSED_RECON_EXCEPTION_STATUSES] } },
        select: { dedupeKey: true },
      });
      if (openUnbalanced.length > 0) {
        const handledAt = await lastHandledAt(tenant.id);
        const byNetworkDay = new Map<string, { network: DepositNetwork; windowDate: string; tokens: TokenConfig[] }>();
        for (const x of openUnbalanced) {
          const m = /^(D22|D23):recon_unbalanced:(.+):(\d{4}-\d{2}-\d{2})$/.exec(x.dedupeKey);
          const ref = m ? parseChannelKey(m[2]) : null;
          if (!m || !ref) continue;
          const latest = await prisma.reconBalanceSheet.findFirst({
            where: { tenantId: tenant.id, channelKey: m[2], windowDate: m[3] }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { createdAt: true },
          });
          if (latest && latest.createdAt.getTime() >= handledAt) continue; // 表之后没人处置过,不重算
          try {
            if (ref.family === 'fiat') {
              const adapter = fiatAdapterOf(ref.channel);
              if (!adapter) continue;
              push(tenant.id, [await runFiatSheet(tenant, adapter, m[3], { mode: 'recompute', clock: opts.clock })]);
              recomputed++;
            } else {
              const network = ref.network as DepositNetwork;
              const fam = familyOf(network) as ChainFamily;
              const token = networkConfig(network).tokens.find((t) => cryptoChannelKey(network, t.contract, fam) === m[2]);
              if (!token) continue;
              const k = `${network}|${m[3]}`;
              const g = byNetworkDay.get(k) ?? { network, windowDate: m[3], tokens: [] };
              g.tokens.push(token); byNetworkDay.set(k, g);
            }
          } catch (e) { fail.noteItem(e); }
        }
        for (const g of byNetworkDay.values()) {
          try {
            push(tenant.id, await runCryptoSheetsForNetwork(tenant, g.network, g.windowDate, { mode: 'recompute', reader: opts.reader, clock: opts.clock, tokens: g.tokens }));
            recomputed += g.tokens.length;
          } catch (e) { fail.noteItem(e); }
        }
      }
    } catch (e) {
      fail.note(e);
    }
  }
  const written = entries.filter((e) => e.status === 'written');
  const unres = written.filter((e) => e.outcome === 'UNRESOLVABLE');
  const first = unres[0];
  return {
    ranAt: now.toISOString(), entries,
    written: written.length,
    unbalanced: written.filter((e) => e.outcome === 'UNBALANCED').length,
    unresolvable: unres.length,
    firstUnresolvable: first ? `${first.channelKey} ${first.windowDate}:${first.reason ?? ''}` : null,
    builtExceptions: written.filter((e) => e.builtException).length,
    recomputed,
    ...failureSummary(fail),
  };
}

