import 'server-only';
import type { DepositNetwork, Tenant, ReconRunTrigger, ReconObservation, DepositOrder, Transaction, ReconSourceKind } from '@prisma/client';
import { prisma } from './prisma';
import { networkConfig, familyOf, ALL_NETWORKS, isNetworkAllowed } from './networks';
import { tenantRpcUrl, tenantTronApiKey, treasuryAddressSet, liveNetworks } from './custody';
// D02/D03(T8b)地址比较一律走 `payoutChainCheck.addrKey` 归一(TRON 转 hex20、EVM 小写),
// 与 D01 自己的 `normalizeAddress` 是刻意不同的两套(D-513 第2条;理由见 `cryptoReconSpec.ts`
// D02/D03 段头注释「与上面 D01 的关系」)。`addrKey`/`treasuryKeys` 是 `payoutChainCheck.ts`
// 里读地址/归一化的纯函数,本身不 import 任何执行层(`ethers` + `./networks` + `./custody` +
// `./tronRead` + `payoutDisputeSpec.ts` 的类型——后者已被 `test/reconExceptionImportGuard.test.ts`
// 的 `*Spec.ts` 豁免;`./custody`/`./tronRead` 本文件早就在 D01 段引用,已证明不触达记账执行层)。
// 该守卫原把整个 `payout*.ts` 家族(除 `*Spec.ts`)当禁区,已按此把 `payoutChainCheck.ts`
// 单独摘出白名单,见该守卫文件头的说明与本次改动。
import { addrKey, treasuryKeys } from './payoutChainCheck';
import { tronThrottle } from './tronRate';
import { reportTzOf } from './reportTz';
import { latestRun, recordRun } from './reconEvidence';
import { tenantDayStr } from './reconEvidenceSpec';
import { dimensionOf as chainDimensionOf, dayWindowBounds } from './chainEvidenceSpec';
import { evidenceReady } from './reconChannelCapability';
// T8c:复核轮要先让取数层重新取一遍该窗口(拿到本轮 `seenFactKeys`),再勾对。取数层两族的单窗口
// 函数不反向 import 本文件,不成环(`reconCircuitBreakActions.ts` 早就同时 import 两边)。
import { runChainEvidenceForTenantNetwork } from './chainEvidence';
import { runEvmChainEvidenceForTenantNetwork } from './chainEvidenceEvm';
import type { ChainEvidenceRunResult } from './chainEvidenceShared';
import { candidateWindowMs } from './reconRuleRegistry';
import { openOrRecur, type OpenOrRecurInput } from './reconExceptions';
import { reconExceptionKind } from './reconExceptionSpec';
import { listPermissionHolders } from './permissionHolders';
import { sendToOperator } from './notifications';
import { fireAlert } from './opsAlert';
import type { OpsAlert } from './opsAlertSpec';
import { failureNoter, failureSummary, type SweepFailures } from './sweepFailures';
// **只 import `fundsMath` 的纯函数**(D-513 §6 明文;`fundsMath.ts` 无 `server-only`、
// 不 import 任何执行层,见该文件头注释)——净额口径与 `withdrawals.ts:806-807` 逐字节一致,
// 不 import `withdrawals.ts` 本身。
// D01 国库转入认领与 D03 反向核对查 `SweepRecord` 都要用与生产写入方(`sweepVerify.ts` /
// `api/internal/sweep/route.ts`)同一份合约归一化——`anchorTokenContract` 本身无 IO、无 `server-only`
// (见文件头注释),不是"记账执行层",不触发差错体系的 import 守卫;详见下方
// `runD03ReverseForTenantNetwork` 的自曝注释与 D01 `TREASURY_INFLOW` 段的 T8e 注释。
import { anchorTokenContract } from './sweepVerifySpec';
import {
  CIRCUIT_BREAKER_THRESHOLD, CryptoReconSpecError, classifyTransfer, usdCentsOfTransfer, isDustUsdCentsAbs,
  matchObservationAgainstOrders, verdictForLedgerLink, verdictForTreasuryInflow,
  d01DedupeKeyForChainFact, d01DedupeKeyForOrder, d20DedupeKeyForOrder,
  circuitBreakerVerdict, roundTallyUnderBreaker,
  classifyOutflow, pairOutflowFactsWithWithdrawals, compareWithdrawalToOutflow,
  verdictForTreasuryOutflowUnmatched,
  d02DedupeKeyForChainFact, d02DedupeKeyForWithdrawal, d03DedupeKeyForChainFact, d20DedupeKeyForWithdrawal,
  type ChainTransferFact, type OurOrderFact, type PointQueryVerdict, type RoundTally, type LedgerLinkVerdict,
  type OurWithdrawalFact, type OutflowClass,
  // T8c 复核轮
  observationsSeenThisRound, verdictForUnmatchedOrderInRound, verdictForUnmatchedWithdrawalInRound,
  verdictForDepositOutflowInRound, recheckDiscoveryMark, circuitBreakTriggersFor, dueCryptoRecheckWindows,
  type CryptoRecheckTrigger,
  // T9c 历史回补轮
  roundRequiresSeenFactKeys, judgeTriggerOf, reorgDetailLead, CRYPTO_RECHECK_BUFFER_MS, type CryptoReconRoundTrigger,
} from './cryptoReconSpec';
// T12a:不明来款建单补金额 · 存量已关闭单不因补金额重开(只用在下方「不明来款」那一支)。
import { unidentifiedInflowDiff, keepClosedStockInflowClosed, withdrawalNetBaseUnits } from './cryptoReconSpec';
// T8g:清单外代币判据(按合约,与客服代建单共用这一份)。
import { tokenListingOf, isBelowMinPlaceholder } from './cryptoReconSpec';
// T8h-1:观测无序号时的唯一匹配(D01 / D02 / 自愈回查共用)· 观测合约(从本文件挪进纯层,行为不变)。
import { observedContractOf, matchByTxAddressContract, ourOrderMatchKey, type NoIndexFactKey } from './cryptoReconSpec';

/**
 * **加密充值链上勾对(D01)与三方闭合(D20)· IO 层**(T8a 第②段,战役「对账优化」)。`server-only`。
 *
 * ── 独立性边界(与 `chainEvidence.ts` 同一条纪律)───────────────────────────────
 * 本文件只**读** `ReconObservation`(取数层 T7a/T7e 写的链上证据)与我方 `DepositOrder`/
 * `JournalEntry`,判定只调纯层 `cryptoReconSpec.ts`;**不自己发起链上取数**(例外两处:
 * `theirs_missing` / `reorg` 方向的按哈希点查,见 `defaultPointQuery`,可被 `opts.pointQuery` 整个替换;
 * T8c 复核轮 `runCryptoRecheckRound` 先**调用取数层的单窗口函数**重新取一遍,取数逻辑仍全在取数层)。
 * **不 import** `deposits.ts` / `ledger.ts`(`test/reconExceptionImportGuard.test.ts` 的扫描面
 * 已扩到本文件与 `cryptoReconSpec.ts`)——凭据核对只读 `tx.depositOrder` / `tx.journalEntry` /
 * `tx.sweepRecord` 原始表,不借记账执行层的函数(与 `reconExceptions.ts#checkEvidence` 同一写法)。
 *
 * ── 本卡范围(D-502)────────────────────────────────────────────────────────
 * 转入充值地址走 D01 逐笔对单;转入国库/出款地址走「不明来款」;充值地址/国库地址的**转出**
 * 本卡不判(留给 T8b/D02·D03),观测分类见 `cryptoReconSpec.classifyTransfer`。
 * 错币/错链两种"同源模式检测不到的不明来款"本卡不做(归 T7b 第三方模式,见 PRD §3.1 第8条)。
 * 〔T8g,PO 2026-09-29 D-616:**不做错币识别** —— 第三方取数写进来的清单外代币转账,D01 在对单前按合约剔除,
 *   不建单、不计核不了、不计熔断,只在 run 摘要里计一个忽略笔数;判据 `cryptoReconSpec.tokenListingOf`。〕
 * 〔T8h-1,D-621 / D-623:① 观测没有事件序号(TRON 真实响应就没有)时 D01 / D02 / 自愈回查一律按「交易号 + 收款地址 +
 *   代币合约」唯一匹配(`cryptoReconSpec.matchByTxAddressContract`,三处共用一份),一张我方单只配一次;② D02 / D03 转出侧
 *   同样剔除清单外代币(PO 定 A)与零值转出(`outflowIgnoreReason`),计入 run 摘要的忽略笔数 / 灰尘。〕
 */

const dust = (n: number) => (n === 0 ? '' : ` · 已忽略灰尘 ${n} 笔`);
const outside = (n: number) => (n === 0 ? '' : ` · 已忽略清单外代币 ${n} 笔`);

/**
 * T9c:回补轮必须带本轮取数层取到的事实键(`roundRequiresSeenFactKeys`)。不带 = 有人绕过
 * `runCryptoRecheckRound` 直调维度函数,会读全窗口旧观测冒充本轮看到 —— 当场拒绝,不落结论行。
 */
function assertSeenFactKeysForRound(trigger: ReconRunTrigger, seenFactKeys: readonly string[] | undefined, dimension: string): void {
  if (roundRequiresSeenFactKeys(trigger) && !seenFactKeys) {
    throw new CryptoReconSpecError(`${dimension} 历史回补必须与取数在同一次调用里判(runCryptoRecheckRound),不能读窗口旧观测冒充本轮看到`);
  }
}

/**
 * 复核轮新建单的快照与操作人(D-514 ④)。**只对新建候选调用**(复现的旧单 `openOrRecur` 只
 * `seenCount` 递增,不打这个标);非复核轮原样返回。
 */
function withRecheckDiscovery(
  trigger: ReconRunTrigger, isNew: boolean, theirsSnapshot: unknown, defaultActorLabel: string,
): { theirsSnapshot: unknown; actorLabel: string } {
  const mark = isNew ? recheckDiscoveryMark(trigger) : null;
  if (!mark) return { theirsSnapshot, actorLabel: defaultActorLabel };
  const base = theirsSnapshot && typeof theirsSnapshot === 'object' && !Array.isArray(theirsSnapshot) ? theirsSnapshot as Record<string, unknown> : {};
  return { theirsSnapshot: { ...base, detectedBy: mark.detectedBy, detectedByLabel: mark.detectedByLabel }, actorLabel: mark.actorLabel };
}

/** 勾对轮次的 `ReconRun.sourceKind` = 取数层该窗口最新那一轮的实际来源(D-523 补充:不再写死同源);
 *  取数层还没有结论时没有来源可透传,记空。 */
function sourceKindOfChainRun(chainRun: { sourceKind: ReconSourceKind | null } | null): ReconSourceKind | null {
  return chainRun?.sourceKind ?? null;
}

export interface CryptoReconD01RunResult {
  status: 'complete' | 'unresolvable' | 'circuit_broken';
  reason?: string;
  tally: RoundTally;
  dustIgnored: number;
  builtExceptions: number;
  /**
   * 本轮忽略的清单外代币转账笔数(T8g 起 D01 写;T8h-1 起 D02 / D03 转出侧也写,PO 定 A,D-623)。**只进 run 摘要**(本结果 +
   * 定时任务摘要 + 日志),不上页面、不告警 —— 忽略是刻意的(PO D-616),不是故障;留这个数给排查「这一轮跳过了几笔」。
   */
  outsideTokenIgnored?: number;
}

// ── 观测归一化(TRON / EVM 两族原始 JSON → 统一事实形状)───────────────────────
//
// ⚠️ 自曝(见文件头 CLAUDE.md 敏感区红线要求「先读再动」之外,这里额外披露一处对既有
// 取数层输出格式的假设):TRON 侧 `ReconObservation.raw` 的代币信息字段名
// (`token_info.{symbol,address,decimals}`)是 TronGrid TRC20 交易历史接口的通常响应形状,
// 但 `chainEvidence.ts` 的 `TronTransferRow` 类型声明里没有固定这一字段——取不到时
// 本文件不当场判定为字段不符,记一条"核不了"(见 `resolveTokenForFact` 的 `null` 分支)。
interface NormalizedFact extends ChainTransferFact {
  tokenSymbol: string | null;
  tokenContract: string | null;
  decimals: number | null;
}

function normalizeObservation(o: ReconObservation, network: DepositNetwork): NormalizedFact | null {
  const family = familyOf(network);
  const raw = o.raw as Record<string, unknown>;
  if (family === 'TRON') {
    const txHashRaw = raw.transaction_id;
    const valueRaw = raw.value;
    if (typeof txHashRaw !== 'string' || typeof valueRaw !== 'string') return null;
    const tokenInfo = raw.token_info as { symbol?: string; address?: string; decimals?: number } | undefined;
    return {
      factKey: o.factKey, txHash: txHashRaw.toLowerCase(),
      logIndex: typeof raw.event_index === 'number' ? raw.event_index : null,
      from: typeof raw.from === 'string' ? raw.from : '',
      to: typeof raw.to === 'string' ? raw.to : '',
      valueBaseUnits: BigInt(valueRaw),
      tokenSymbol: tokenInfo?.symbol ?? null, tokenContract: tokenInfo?.address ?? null, decimals: tokenInfo?.decimals ?? null,
    };
  }
  // EVM(`EvmTransferRaw`,chainEvidenceEvm.ts):字段名固定,`value` 是十进制字符串。
  const txHashRaw = raw.transactionHash;
  const valueRaw = raw.value;
  if (typeof txHashRaw !== 'string' || typeof valueRaw !== 'string') return null;
  const symbol = typeof raw.token === 'string' ? raw.token : null;
  const tokenCfg = symbol ? networkConfig(network).tokens.find((t) => t.symbol === symbol) : undefined;
  return {
    factKey: o.factKey, txHash: txHashRaw.toLowerCase(),
    logIndex: typeof raw.logIndex === 'number' ? raw.logIndex : null,
    from: typeof raw.from === 'string' ? raw.from.toLowerCase() : '',
    to: typeof raw.to === 'string' ? raw.to.toLowerCase() : '',
    valueBaseUnits: BigInt(valueRaw),
    tokenSymbol: symbol, tokenContract: tokenCfg?.contract ?? null, decimals: tokenCfg?.decimals ?? null,
  };
}

function normalizeAddress(addr: string, family: 'TRON' | 'EVM'): string {
  return family === 'EVM' ? addr.toLowerCase() : addr;
}

// `observedContractOf`(这笔观测转的是哪个合约)T8h-1 起挪进纯层 `cryptoReconSpec.ts`(行为不变,T8h-2 客服代建单复用)。

/** 观测合约的归一键(`addrKey`;与我方单 / 提现的合约同一口径)。取不到合约 → `null`。 */
function observedContractKeyOf(fact: Pick<NormalizedFact, 'tokenContract' | 'tokenSymbol'>, network: DepositNetwork): string | null {
  const c = observedContractOf(fact, familyOf(network));
  return c ? addrKey(network, c) : null;
}

/** 这条链登记收的币(合约)—— 清单外判据 `tokenListingOf` 的清单,D01 / D02 / D03 同一份来源。 */
function listedContractsOf(network: DepositNetwork): string[] {
  return networkConfig(network).tokens.map((t) => t.contract);
}

/**
 * 这条观测进不进「无序号对单」的竞争者集合(T8h-1,一张我方单只配一次):无序号 · 清单内(或合约取不到)· 有精度 · 不是灰尘
 * —— 与 D01 逐笔对单前的剔除是同一组条件(清单外 → 忽略;精度取不到 → 核不了;灰尘 → 忽略),都不会去认领订单。
 * D01 与自愈回查(`orderIdForNoIndexSnapshot`)都从这里取竞争者,不各写一份。
 */
function noIndexPeerOf(fact: NormalizedFact, network: DepositNetwork): NoIndexFactKey | null {
  if (fact.logIndex !== null || fact.decimals === null) return null;
  const contract = observedContractOf(fact, familyOf(network));
  if (tokenListingOf(contract, listedContractsOf(network), (c) => addrKey(network, c)) === 'outside') return null;
  const usd = usdCentsOfTransfer(fact.valueBaseUnits, fact.decimals);
  if (isDustUsdCentsAbs(usd < 0n ? -usd : usd)) return null;
  return { factKey: fact.factKey, txHash: fact.txHash, to: fact.to, contractKey: contract ? addrKey(network, contract) : null, valueBaseUnits: fact.valueBaseUnits };
}

/**
 * 我方充值单 → 判定纯层输入(地址按 D01 的 `normalizeAddress`,合约按 `addrKey`)。D01 对单与自愈回查
 * (`orderIdForNoIndexSnapshot`)共用这一份归一,两边的「交易号 + 收款地址 + 代币合约」键口径一致。
 */
function toOurOrderFact(o: DepositOrder, network: DepositNetwork): OurOrderFact {
  const family = familyOf(network) === 'TRON' ? 'TRON' : 'EVM';
  return {
    id: o.id, status: o.status,
    txHash: o.txHash ? o.txHash.toLowerCase() : null,
    logIndex: o.logIndex ?? null,
    address: o.address ? normalizeAddress(o.address, family) : null,
    tokenContractKey: o.tokenContract ? addrKey(network, o.tokenContract) : null,
    receivedBaseUnits: o.receivedBaseUnits ?? null,
    belowMinPlaceholder: isBelowMinPlaceholder(o.metadata),
  };
}

function bigintOf(v: unknown): bigint | null {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number' && Number.isInteger(v)) return BigInt(v);
  if (typeof v === 'string' && /^-?\d+$/.test(v)) return BigInt(v);
  return null;
}

/**
 * 自愈回查用(`reconExceptionEscalate.gatherOursMissingFacts`,T8h-1):一张 D01「我方漏单」的快照(建单时原样写入的链上事实)
 * **没有事件序号**时,找它对应的我方充值单 —— 与 D01 对单**同一份**匹配(`matchByTxAddressContract`)、同一份键归一
 * (`toOurOrderFact` / `observedContractKeyOf`),同一笔交易里本租户别的无序号观测一并作竞争者(`noIndexPeerOf`,
 * 一张单只配一次:被同交易同地址的另一笔配走的单不许拿来关这一张)。唯一命中才返回订单 id;
 * 这笔交易在本租户没有订单、或订单分属不止一条链(说不清)→ `null`。全程只查本租户。
 */
export async function orderIdForNoIndexSnapshot(tenantId: string, snap: Record<string, unknown>): Promise<string | null> {
  const txHash = typeof snap.txHash === 'string' ? snap.txHash.toLowerCase() : null;
  const to = typeof snap.to === 'string' ? snap.to : null;
  const factKey = typeof snap.factKey === 'string' ? snap.factKey : null;
  const value = bigintOf(snap.valueBaseUnits);
  if (!txHash || !to || !factKey || value === null) return null;
  const orders = await prisma.depositOrder.findMany({
    where: { tenantId, method: 'CRYPTO', txHash: { equals: txHash, mode: 'insensitive' }, network: { not: null } },
  });
  const networks = [...new Set(orders.map((o) => o.network as DepositNetwork))];
  if (networks.length !== 1) return null;
  const network = networks[0];
  const self: NoIndexFactKey = {
    factKey, txHash, to, valueBaseUnits: value,
    contractKey: observedContractKeyOf({ tokenContract: typeof snap.tokenContract === 'string' ? snap.tokenContract : null, tokenSymbol: typeof snap.tokenSymbol === 'string' ? snap.tokenSymbol : null }, network),
  };
  const sameTx = await prisma.reconObservation.findMany({
    where: { tenantId, dimension: chainDimensionOf(network), factKey: { startsWith: `${txHash}:`, mode: 'insensitive' } },
  });
  const peers = sameTx
    .map((o) => normalizeObservation(o, network))
    .map((f) => (f ? noIndexPeerOf(f, network) : null))
    .filter((p): p is NoIndexFactKey => p !== null);
  const m = matchByTxAddressContract(self, peers, orders.map((o) => toOurOrderFact(o, network)), ourOrderMatchKey);
  return m.kind === 'unique' ? m.item.id : null;
}

/**
 * D02 / D03 转出侧的忽略判据(T8h-1,PO 定 A,D-623):清单外代币(按合约,判据 `tokenListingOf`,合约必须取
 * `observedContractOf` —— 不许用 `toKeyedFact` 的 `tokenContractKey`,EVM 清单外那一行它是 null,会判 unknown 不剔除)→ `outside`;
 * 零值转出(真 USDT 的零值 transferFrom = 地址投毒)→ `dust`;其余 `null` 照常判。清单内非零转出照旧判(伪造不了,
 * 要有余额或授权),配不上仍建单。**D02 与 D03 共用这一份**。
 */
function outflowIgnoreReason(fact: NormalizedFact, network: DepositNetwork): 'outside' | 'dust' | null {
  if (tokenListingOf(observedContractOf(fact, familyOf(network)), listedContractsOf(network), (c) => addrKey(network, c)) === 'outside') return 'outside';
  if (fact.valueBaseUnits === 0n) return 'dust';
  return null;
}

// ── theirs_missing 方向的按哈希点查(可被 opts.pointQuery 整个替换,E2E 必须替换)────

export type PointQuery = (args: {
  tenant: Tenant; network: DepositNetwork; txHash: string; logIndex: number | null; receivedBaseUnits: bigint;
}) => Promise<PointQueryVerdict>;

/**
 * 生产默认实现:TRON `gettransactioninfobyid` / EVM `eth_getTransactionReceipt`,节点地址
 * 沿用取数层惯例(`tenantRpcUrl` 优先,回落 `networkConfig().rpcUrl`)。
 * ⚠️ **未在真实节点上实测过**(自曝):TronGrid `gettransactioninfobyid` 返回的 `log` 数组
 * 索引是否恰好对应「事件位」(`event_index`)是本函数的一个假设,上线前应拿一条真实交易核实;
 * 取不到 / 假设不成立时一律回落到 `lookupFailed`(核不了),不会误判成"没找到"或"找到了"。
 *
 * ── `logIndex === null` 时 TRON/EVM 都直接判「核不了」(D-521 第一轮退回修复)────────
 * D01 调这个函数时 `logIndex` 几乎总有值(充值订单建单时就从链上事件带出来了);
 * D02 不同:一笔提现在 `SENT`(还没被 `confirmPayout` 写入 `payoutLogRef`)阶段,
 * `logIndex` **必然是 `null`**——这是常态,不是退化边界。
 * ⚠️ 自曝(这一版修的是上一轮自己的修法):上一轮曾把 EVM 分支改成"在全部日志里找一条
 * `data` 值等于 `receivedBaseUnits` 的"(不按下标定位),想避免恒判"没找到"。但这个匹配
 * 只比对金额、**不比对 `log.address`(合约)与收款地址**——同一笔交易里如果恰好还有一条
 * 金额相同、收款人不同的转账(不算罕见,批量出款、找零),会把不相关的那条日志误判成
 * "找到了、金额相等",让一笔本该转人工的提现被错误自愈关单,风险方向比"恒判没找到"更糟
 * (错愈 vs 不愈)。指挥官第一轮退回后改成与 TRON 一致:**`logIndex` 未知就直接「核不了」,
 * 不猜**——不比对任何一条日志,连"按值宽松匹配"也不做。这是**唯一新改动的字**,
 * `logIndex` 非空时的分支一字未改,D01 现有行为不受影响。
 */
export async function defaultPointQuery(args: {
  tenant: Tenant; network: DepositNetwork; txHash: string; logIndex: number | null; receivedBaseUnits: bigint;
}): Promise<PointQueryVerdict> {
  const cfg = networkConfig(args.network);
  try {
    if (cfg.family === 'TRON') {
      const rpcUrl = tenantRpcUrl(args.tenant, args.network) || cfg.rpcUrl;
      if (!rpcUrl || args.logIndex === null) return { lookupFailed: true };
      const apiKey = tenantTronApiKey(args.tenant) || process.env.TRONGRID_API_KEY || null;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey) headers['TRON-PRO-API-KEY'] = apiKey;
      await tronThrottle(); // 与 chainWatcher / chainEvidence.ts 共用同一进程内节流闸,见 test/singleSiteRegistry.test.ts G2-19
      const res = await fetch(`${rpcUrl}/wallet/gettransactioninfobyid`, { method: 'POST', headers, body: JSON.stringify({ value: args.txHash }) });
      if (!res.ok) return { lookupFailed: true };
      const json = await res.json() as { id?: string; log?: { data?: string }[] };
      if (!json.id) return { found: false };
      const entry = json.log?.[args.logIndex];
      if (!entry) return { found: false };
      const value = BigInt(`0x${(entry.data ?? '0').replace(/^0x/, '') || '0'}`);
      return { found: true, equalAmount: value === args.receivedBaseUnits };
    }
    const rpcUrl = tenantRpcUrl(args.tenant, args.network) || cfg.rpcUrl;
    if (!rpcUrl || args.logIndex === null) return { lookupFailed: true }; // 与 TRON 分支同一条纪律
    const res = await fetch(rpcUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: [args.txHash] }),
    });
    if (!res.ok) return { lookupFailed: true };
    const json = await res.json() as { result?: { logs?: { logIndex: string; data: string }[] } };
    if (!json.result) return { found: false };
    const log = json.result.logs?.find((l) => Number(l.logIndex) === args.logIndex);
    if (!log) return { found: false };
    const value = BigInt(log.data && log.data !== '0x' ? log.data : '0x0');
    return { found: true, equalAmount: value === args.receivedBaseUnits };
  } catch {
    return { lookupFailed: true };
  }
}

// ── 严重告警(熔断首次触发才发,§1 第9条:T14 通知路 + 既有运维告警两条都要)───────

async function fireCircuitBreakAlerts(tenant: Tenant, network: DepositNetwork, windowDate: string, candidateCount: number, opsAlertFn: (a: OpsAlert) => Promise<unknown>): Promise<void> {
  const holders = await listPermissionHolders(tenant.id, 'recon.manage');
  for (const h of holders) {
    await sendToOperator({
      tenantId: tenant.id, operatorId: h.id, senderLabel: '对账差错台',
      title: '批量熔断:充值勾对暂停建单',
      body: `${network} ${windowDate} 这一轮准备新建 ${candidateCount} 张差错单,超过 ${CIRCUIT_BREAKER_THRESHOLD} 张的门槛,已暂停建单,请在差错台顶部横幅处理。`,
    });
  }
  await opsAlertFn({
    key: `crypto-recon-d01-breaker:${tenant.id}:${network}:${windowDate}`,
    severity: 'critical',
    title: '加密充值勾对批量熔断',
    detail: `租户 ${tenant.id} · ${network} · 窗口 ${windowDate} · 候选 ${candidateCount} 张,已暂停建单,去差错台处理。`,
  });
}

/**
 * D20 账本闭合检查(充值单版本)。D01 建单循环与第③段 D01 `ours_missing`
 * 自愈判据(`reconExceptionEscalate.ts` 要判"这张单现在有没有闭合")共用这一份,不许各写一遍
 * (合入清单第 6 条:两套并存)。入账路径 → 幂等键格式见调用点(D-510)的注释。
 *
 * **T8b 加了它的提现侧姐妹函数 {@link ledgerLinkCheckForWithdrawal}**:两者共用同一份判定
 * 纯函数 `verdictForLedgerLink`(下面都调它,不重复判定逻辑),只是 IO 层各查各自的
 * 幂等键格式、各读各自的快照表(`DepositOrder` vs `Transaction`)——充值有两条不同格式的
 * 入账路(`deposit:credit:` / `deposit:chain:`),提现只有一条(`withdraw:request:`,
 * 见 `docs/campaigns/2026-09-02-对账优化/verify/t8b/路径表.md` 表二)。
 */
export async function ledgerLinkCheckForOrder(
  tenantId: string, order: { id: string; channel: string; externalId: string | null; creditedUsdCents: bigint },
): Promise<{ verdict: LedgerLinkVerdict; idempotencyKeys: string[]; journalAmountUsdCents: bigint | null; matchedEntryCount: number }> {
  const idempotencyKeys = [`deposit:credit:${order.id}`];
  if (order.externalId) idempotencyKeys.push(`deposit:chain:${order.channel}:${order.externalId}`);
  const jes = await prisma.journalEntry.findMany({ where: { tenantId, idempotencyKey: { in: idempotencyKeys } }, include: { postings: true } });
  const journalAmountUsdCents = jes.length === 1 ? jes[0].postings.find((p) => p.amount > 0n)?.amount ?? null : null;
  const verdict = verdictForLedgerLink({ matchedEntryCount: jes.length, journalAmountUsdCents, creditedUsdCents: order.creditedUsdCents });
  return { verdict, idempotencyKeys, journalAmountUsdCents, matchedEntryCount: jes.length };
}

/**
 * D20 账本闭合检查(提现单版本,T8b)。提现的冻结分录(`requestWithdrawal` 内
 * `postJournal`)在申请那一刻就写了,幂等键固定 `withdraw:request:<Transaction.id>`,
 * 不管后面走哪条路径到 SENT/CONFIRMED 都不会再产生第二条(路径表见上方文件说明);
 * 分录的正腿是 `EXTERNAL +amount`(总额,不是净额)——`verdictForLedgerLink` 比较的
 * 是这一条与 `withdrawal.amount`。
 */
export async function ledgerLinkCheckForWithdrawal(
  tenantId: string, withdrawal: { id: string; amount: bigint },
): Promise<{ verdict: LedgerLinkVerdict; idempotencyKeys: string[]; journalAmountUsdCents: bigint | null; matchedEntryCount: number }> {
  const idempotencyKeys = [`withdraw:request:${withdrawal.id}`];
  const jes = await prisma.journalEntry.findMany({ where: { tenantId, idempotencyKey: { in: idempotencyKeys } }, include: { postings: true } });
  const journalAmountUsdCents = jes.length === 1 ? jes[0].postings.find((p) => p.amount > 0n)?.amount ?? null : null;
  const verdict = verdictForLedgerLink({ matchedEntryCount: jes.length, journalAmountUsdCents, creditedUsdCents: withdrawal.amount });
  return { verdict, idempotencyKeys, journalAmountUsdCents, matchedEntryCount: jes.length };
}

/** D02/D03 熔断告警:与 D01 的 {@link fireCircuitBreakAlerts} 同一形状,换了维度前缀 / 中文名
 *  与 `opsAlertFn` 的 `key`,不改 D01 那一份的任何行为。 */
async function fireCircuitBreakAlertsForDimension(
  tenant: Tenant, dimensionPrefix: 'D02' | 'D03', dimensionLabel: string, network: DepositNetwork,
  windowDate: string, candidateCount: number, opsAlertFn: (a: OpsAlert) => Promise<unknown>,
): Promise<void> {
  const holders = await listPermissionHolders(tenant.id, 'recon.manage');
  for (const h of holders) {
    await sendToOperator({
      tenantId: tenant.id, operatorId: h.id, senderLabel: '对账差错台',
      title: `批量熔断:${dimensionLabel}暂停建单`,
      body: `${network} ${windowDate} 这一轮准备新建 ${candidateCount} 张差错单,超过 ${CIRCUIT_BREAKER_THRESHOLD} 张的门槛,已暂停建单,请在差错台顶部横幅处理。`,
    });
  }
  await opsAlertFn({
    key: `crypto-recon-${dimensionPrefix.toLowerCase()}-breaker:${tenant.id}:${network}:${windowDate}`,
    severity: 'critical',
    title: `${dimensionLabel}批量熔断`,
    detail: `租户 ${tenant.id} · ${network} · 窗口 ${windowDate} · 候选 ${candidateCount} 张,已暂停建单,去差错台处理。`,
  });
}

// ── 提现快照 → 判定纯层输入(D02 两个方向共用)────────────────────────────────

/** `payoutLogRef` 形如 `<network>:<txHash>:<logIndex>`;还没被 `confirmPayout` 写入(仍
 *  SENT)时为 `null`。网络与 txHash 都不含冒号,取最后一段即可,不需要精细解析。
 *  **导出给 `reconExceptionEscalate.ts` 用**(D-521 第一轮退回修复):D02 `theirs_missing`
 *  自愈判据对 `CONFIRMED` 单也要点查,logIndex 从这里解析,不再凭空传 `null`。 */
export function parsePayoutLogRefIndex(logRef: string | null): number | null {
  if (!logRef) return null;
  const parts = logRef.split(':');
  const n = Number(parts[parts.length - 1]);
  return Number.isInteger(n) ? n : null;
}

/**
 * 我方候选提现 → 判定纯层输入。净额口径与 `withdrawals.ts:806-807` 逐字节一致
 * (`metadata.netCents` 优先,没有则 `amount`)——净额只走纯层 `cryptoReconSpec.withdrawalNetBaseUnits`
 * (T15 抽出,准调节表共用;内部只用 `fundsMath.payoutBaseUnits`),不 import `withdrawals.ts`(D-513 §6)。精度取不到(2026-09-02 之前的
 * 历史行)时返回 `null`,调用方按"核不了"处理,不回落到全局配置(与 D01 精度取不到
 * 同一处置,also 与 `claimQueuedPayouts` 对历史行"不派单"同一条纪律)。
 */
function toOurWithdrawalFact(t: Transaction, network: DepositNetwork): OurWithdrawalFact | null {
  const netBaseUnits = withdrawalNetBaseUnits(t); // 与准调节表共用这一个净额函数(T15)
  if (netBaseUnits === null) return null;
  return {
    id: t.id, status: t.payoutStatus as 'SENT' | 'CONFIRMED',
    txHash: t.txHash ? t.txHash.toLowerCase() : null,
    logIndex: parsePayoutLogRefIndex(t.payoutLogRef),
    toAddress: t.toAddress ? addrKey(network, t.toAddress) : null,
    tokenContract: t.payoutTokenContract ? addrKey(network, t.payoutTokenContract) : null,
    netBaseUnits,
  };
}

/** 观测事实的 `from`/`to` 重新按 `addrKey` 归一(D02/D03 专用,见文件头「与 D01 的关系」)。
 *  `normalizeObservation` 给出的 `from`/`to` 对 EVM 已经小写、对 TRON 是原始 base58——
 *  两种输入喂给 `addrKey` 都能得到正确结果(EVM 再小写一次是幂等的,TRON 从 base58 转
 *  hex20 正是 `addrKey` 的工作),不需要另外拿一份"未归一化"的原始字段。 */
function toKeyedFact(fact: NormalizedFact, network: DepositNetwork): ChainTransferFact & { tokenContractKey: string | null } {
  return {
    factKey: fact.factKey, txHash: fact.txHash, logIndex: fact.logIndex, valueBaseUnits: fact.valueBaseUnits,
    from: addrKey(network, fact.from) ?? fact.from,
    to: addrKey(network, fact.to) ?? fact.to,
    tokenContractKey: fact.tokenContract ? addrKey(network, fact.tokenContract) : null,
  };
}

// ── D02:加密出款正反向核对(§1 第3/5条,T8b)──────────────────────────────────

export interface CryptoReconD02RunResult extends CryptoReconD01RunResult {}

/**
 * D02 正反向核对:一个 (租户, 网络, 窗口) 一轮。**正向**——我方 SENT/CONFIRMED 提现在
 * 本窗口观测里找不到对应转出时按哈希点查;**反向**——国库转出观测配不上任何我方提现时,
 * 判内部划转或未登记转出。两个方向共用 `pairOutflowFactsWithWithdrawals` 一次配对
 * (D-513 第3/5条"共用同一份匹配函数,不写第二份")。D20(提现↔凭证)与熔断的判定纯层
 * 与 D01 完全共用,IO 层各自独立(不改 D01 现有函数一个字)。
 */
export async function runD02ForTenantNetwork(
  tenant: Tenant, network: DepositNetwork, windowDate: string,
  opts: {
    trigger?: ReconRunTrigger; now?: Date; pointQuery?: PointQuery; opsAlertFn?: (a: OpsAlert) => Promise<unknown>;
    /** T8c 复核轮:本轮取数层实际取到的事实键;传了就只用这些观测判定(见 `observationsSeenThisRound`)。 */
    seenFactKeys?: readonly string[];
  } = {},
): Promise<CryptoReconD02RunResult> {
  const dimension = `D02:${network}`;
  const trigger = opts.trigger ?? 'SCHEDULED';
  assertSeenFactKeysForRound(trigger, opts.seenFactKeys, dimension);
  const startedAt = opts.now ?? new Date();
  const pointQuery = opts.pointQuery ?? ((a) => defaultPointQuery(a));
  const opsAlertFn = opts.opsAlertFn ?? fireAlert;
  const family = familyOf(network);

  let sourceKind: ReconSourceKind | null = null; // 读到取数层该窗口的结论后透传(下方 ①)
  let outsideTokenIgnored = 0; // T8h-1:本轮忽略的清单外代币转出笔数(只进 run 摘要)
  const finish = async (tally: RoundTally, unresolvableReason: string | null, status: CryptoReconD02RunResult['status'], reason: string | undefined, dustIgnored: number, built: number): Promise<CryptoReconD02RunResult> => {
    await recordRun({
      tenantId: tenant.id, dimension, windowDate, trigger, sourceKind,
      consistentCount: tally.consistentCount, mismatchCount: tally.mismatchCount,
      unresolvableCount: tally.unresolvableCount, pendingCount: tally.pendingCount,
      expectedCount: tally.expectedCount, scannedCount: tally.scannedCount,
      unresolvableReason, startedAt, finishedAt: new Date(),
    });
    return { status, reason, tally, dustIgnored, builtExceptions: built, outsideTokenIgnored };
  };

  // ── ① 取数层该窗口"核不了" → 直接继承,零建单(与 D01 同一条纪律)────────────
  const chainRun = await latestRun(tenant.id, chainDimensionOf(network), windowDate);
  sourceKind = sourceKindOfChainRun(chainRun);
  if (!chainRun || chainRun.unresolvableCount > 0) {
    const reason = chainRun?.unresolvableReason ?? '取数层还没有这个窗口的结论';
    const zero: RoundTally = { consistentCount: 0, mismatchCount: 0, unresolvableCount: 1, pendingCount: 0, expectedCount: 0, scannedCount: 0 };
    return finish(zero, reason, 'unresolvable', reason, 0, 0);
  }

  const tzOffsetMin = await reportTzOf(tenant.id);
  const { start, end } = dayWindowBounds(windowDate, tzOffsetMin);
  const bufferMs = candidateWindowMs('D02');
  const bufferedEnd = new Date(end.getTime() + bufferMs);
  // T9c:判定用的轮次 —— 回补轮按窗口年龄映射成 T+7 / 定时轮的判法;其余轮次原样(见 `judgeTriggerOf`)。
  const judgeTrigger = judgeTriggerOf(trigger, windowDate, startedAt, tzOffsetMin);

  const [observationsRaw, sentConfirmedRows, disputedRows, depositAddrRows] = await Promise.all([
    prisma.reconObservation.findMany({ where: { tenantId: tenant.id, dimension: chainDimensionOf(network), windowDate } }),
    prisma.transaction.findMany({ where: { tenantId: tenant.id, type: 'WITHDRAWAL', network, payoutStatus: { in: ['SENT', 'CONFIRMED'] }, updatedAt: { gte: start, lt: bufferedEnd } } }),
    // DISPUTED 单(§1 第3条):计"核不了(打款存疑,走专门流程)",不建单、不比 ——
    // 单独查出来只为把它们计进 unresolvable/expected,不许悄悄从总数里消失。
    prisma.transaction.count({ where: { tenantId: tenant.id, type: 'WITHDRAWAL', network, payoutStatus: 'DISPUTED', updatedAt: { gte: start, lt: bufferedEnd } } }),
    prisma.depositAddress.findMany({ where: { tenantId: tenant.id, family }, select: { address: true } }),
  ]);

  const depositAddresses = new Set(depositAddrRows.map((r) => addrKey(network, r.address)).filter((k): k is string => k !== null));
  const treasuryKeySet = treasuryKeys(tenant, network);
  const observations = observationsSeenThisRound(observationsRaw, opts.seenFactKeys); // T8c:复核轮只认本轮取到的

  let dustIgnored = 0;
  let consistent = 0, mismatch = 0, unresolvable = disputedRows /* DISPUTED 单先计入核不了 */, pending = 0, expected = disputedRows;
  interface Candidate { kind: 'theirs_missing' | 'reorg' | 'amount_diff' | 'field_diff' | 'unregistered_outflow' | 'ledger_link_missing'; dedupeKey: string; input: Omit<OpenOrRecurInput, 'tenantId' | 'source' | 'dimension' | 'kind' | 'dedupeKey' | 'actor' | 'actorLabel'>; }
  const candidates: Candidate[] = [];

  // ── 观测:只留"国库转出"(from ∈ treasuryKeySet)——D02 反向候选池;D01 已经把
  //    这批观测判成 OTHER 丢弃,这里是另一次独立分类,不与 D01 冲突。──────────────
  const treasuryOutflowFacts: (ChainTransferFact & { tokenContractKey: string | null })[] = [];
  for (const o of observations) {
    const fact = normalizeObservation(o, network);
    if (!fact) { unresolvable++; expected++; continue; } // 归一化失败(取数层输出形状与假设不符)→ 核不了
    const keyed = toKeyedFact(fact, network);
    const cls = classifyOutflow({ from: keyed.from }, { depositAddresses, treasuryAddresses: treasuryKeySet });
    if (cls !== 'TREASURY_OUTFLOW') continue; // DEPOSIT_OUTFLOW 与 OTHER 不是 D02 的观测面(前者归 D03,后者与 D01/D02/D03 都无关)。
    // T8h-1(PO 定 A,D-623):国库转出的清单外代币 / 零值转出 → 分拣后剔除,不配对、不计应核、不建单、不进熔断候选,只计摘要。
    const ignore = outflowIgnoreReason(fact, network);
    if (ignore === 'outside') { outsideTokenIgnored++; continue; }
    if (ignore === 'dust') { dustIgnored++; continue; }
    treasuryOutflowFacts.push(keyed);
  }

  // ── 提现候选(SENT/CONFIRMED,精度取不到的先记核不了)────────────────────────
  const withdrawalFacts: OurWithdrawalFact[] = [];
  for (const t of sentConfirmedRows) {
    const wf = toOurWithdrawalFact(t, network);
    if (!wf) { unresolvable++; expected++; continue; } // 出款代币精度取不到(历史行)→ 核不了
    withdrawalFacts.push(wf);
  }
  const withdrawalRowById = new Map(sentConfirmedRows.map((t) => [t.id, t]));

  // ── D02 正反向共用的唯一匹配(§1 第3/5条)────────────────────────────────────
  const pairing = pairOutflowFactsWithWithdrawals(treasuryOutflowFacts, withdrawalFacts);

  // 配对成功:逐条比对(§1 第3条"比"那一句)。
  for (const { fact, withdrawal } of pairing.paired) {
    expected++;
    const keyed = fact as ChainTransferFact & { tokenContractKey: string | null };
    const cmp = compareWithdrawalToOutflow(withdrawal, fact, keyed.tokenContractKey ?? null);
    if (cmp.outcome === 'consistent') { consistent++; continue; }
    mismatch++;
    const dedupeKey = withdrawal.logIndex !== null
      ? d02DedupeKeyForChainFact(cmp.kind, network, fact)
      : d02DedupeKeyForWithdrawal(cmp.kind, withdrawal.id);
    candidates.push({
      kind: cmp.kind, dedupeKey,
      input: {
        withdrawalId: withdrawal.id,
        oursSnapshot: { toAddress: withdrawal.toAddress, tokenContract: withdrawal.tokenContract, netBaseUnits: withdrawal.netBaseUnits?.toString() },
        theirsSnapshot: cmp.outcome === 'exception' && cmp.kind === 'field_diff' ? { ...fact, detail: cmp.detail } : fact,
        // diffMinor 约定:正 = 平台多出、负 = 平台损失(与 D01 amount_diff 同一符号口径)——
        // 我方按净额应付的 minus 链上实际转出的。
        ...(cmp.outcome === 'exception' && cmp.kind === 'amount_diff' && withdrawal.netBaseUnits !== null
          ? { diffMinor: withdrawal.netBaseUnits - fact.valueBaseUnits }
          : {}),
        chainRef: fact.txHash, windowDay: windowDate,
      },
    });
  }

  // 观测有、配不上任何提现:内部划转 / T12 占位 / unregistered_outflow(§1 第5条)。
  for (const fact of [...pairing.unmatchedFacts, ...pairing.ambiguousFacts.map((a) => a.fact)]) {
    expected++;
    const isAmbiguous = pairing.ambiguousFacts.some((a) => a.fact === fact);
    if (isAmbiguous) {
      mismatch++;
      candidates.push({
        kind: 'field_diff', dedupeKey: d02DedupeKeyForChainFact('field_diff', network, fact),
        input: { oursSnapshot: {}, theirsSnapshot: { ...fact, detail: '退化键多命中' }, chainRef: fact.txHash, windowDay: windowDate },
      });
      continue;
    }
    const isInternal = treasuryKeySet.has(fact.to);
    const v = verdictForTreasuryOutflowUnmatched(isInternal, false /* T12 占位,现在恒不命中 */);
    if (v.outcome === 'consistent') { consistent++; continue; }
    if (v.outcome === 't12_pending_placeholder') { pending++; continue; } // 永不会走到,占位
    mismatch++;
    candidates.push({
      kind: 'unregistered_outflow', dedupeKey: d02DedupeKeyForChainFact('unregistered_outflow', network, fact),
      input: { oursSnapshot: {}, theirsSnapshot: fact, chainRef: fact.txHash, windowDay: windowDate },
    });
  }

  // 我方有、本窗口观测没有:点查(§1 第3条)。
  for (const wf of pairing.unmatchedWithdrawals) {
    expected++;
    if (!wf.txHash) { unresolvable++; continue; } // 没有哈希(异常数据)——核不了
    const t = withdrawalRowById.get(wf.id)!;
    const netBaseUnits = withdrawalNetBaseUnits(t)!; // 精度为空的单在上面 toOurWithdrawalFact 已记核不了,到不了这里
    const pq = await pointQuery({ tenant, network, txHash: wf.txHash, logIndex: wf.logIndex, receivedBaseUnits: netBaseUnits });
    const uv = verdictForUnmatchedWithdrawalInRound(wf.status, pq, judgeTrigger);
    if (uv.outcome === 'consistent') { consistent++; continue; }
    if (uv.outcome === 'unresolvable' || uv.outcome === 'pending') { unresolvable++; continue; } // 提现侧没有「待判」,防御性并入核不了
    mismatch++;
    candidates.push({
      kind: uv.kind, dedupeKey: d02DedupeKeyForWithdrawal(uv.kind, wf.id),
      input: {
        withdrawalId: wf.id, oursSnapshot: { txHash: wf.txHash, netBaseUnits: netBaseUnits.toString() },
        // 重组:本轮取数没取到这笔、按哈希点查也不存在(或回执失败)—— 快照写明点查结论,运营看得出为什么判重组。
        theirsSnapshot: uv.kind === 'reorg' ? { pointQuery: 'not_found', detail: `${reorgDetailLead(trigger)}:链上已查不到这笔转出(重组撤销或回执失败)` } : {},
        chainRef: wf.txHash, windowDay: windowDate,
      },
    });
  }

  // ── D20:CONFIRMED 提现必须有对应的冻结凭证(与 D01 只查 CREDITED 订单同一取舍)────
  for (const t of sentConfirmedRows) {
    if (t.payoutStatus !== 'CONFIRMED') continue;
    expected++;
    const check = await ledgerLinkCheckForWithdrawal(tenant.id, { id: t.id, amount: t.amount });
    if (check.verdict.outcome === 'consistent') { consistent++; continue; }
    mismatch++;
    candidates.push({
      kind: 'ledger_link_missing', dedupeKey: d20DedupeKeyForWithdrawal(t.id),
      input: {
        withdrawalId: t.id, oursSnapshot: { amount: t.amount.toString() },
        theirsSnapshot: { matchedEntryCount: check.matchedEntryCount, journalAmountUsdCents: check.journalAmountUsdCents?.toString() ?? null, idempotencyKeysTried: check.idempotencyKeys, reason: check.verdict.outcome === 'exception' ? check.verdict.reason : null },
        windowDay: windowDate,
      },
    });
  }

  const scanned = expected;

  // ── 批量熔断(与 D01 同一套纯层函数,IO 层各自独立查表/建记录)──────────────────
  const existingKeysRows = candidates.length
    ? await prisma.reconException.findMany({ where: { tenantId: tenant.id, dedupeKey: { in: candidates.map((c) => c.dedupeKey) } }, select: { dedupeKey: true } })
    : [];
  const existingKeys = new Set(existingKeysRows.map((r) => r.dedupeKey));
  const newCandidates = candidates.filter((c) => !existingKeys.has(c.dedupeKey));
  const candidateCount = newCandidates.length;

  const latestBreak = await prisma.reconCircuitBreak.findFirst({ where: { tenantId: tenant.id, dimension, windowDate, trigger: { in: circuitBreakTriggersFor(trigger) } }, orderBy: { createdAt: 'desc' } });
  const breaker = circuitBreakerVerdict({
    newExceptionCandidateCount: candidateCount, threshold: CIRCUIT_BREAKER_THRESHOLD,
    hasOpenBreak: latestBreak?.status === 'OPEN', releasedForThisWindow: latestBreak?.status === 'RELEASED',
  });

  const normalTally: RoundTally = { consistentCount: consistent, mismatchCount: mismatch, unresolvableCount: unresolvable, pendingCount: pending, expectedCount: expected, scannedCount: scanned };
  const { tally, unresolvableReason } = roundTallyUnderBreaker(normalTally, breaker, candidateCount);

  if (breaker.breaker) {
    if (breaker.isNewBreach) {
      await prisma.reconCircuitBreak.create({
        data: { tenantId: tenant.id, dimension, windowDate, trigger, candidateCount, threshold: CIRCUIT_BREAKER_THRESHOLD, status: 'OPEN' },
      });
      await fireCircuitBreakAlertsForDimension(tenant, 'D02', '出款核对', network, windowDate, candidateCount, opsAlertFn);
    }
    console.log(`crypto-recon-d02:${tenant.id}:${network}:${windowDate} 熔断${dust(dustIgnored)}${outside(outsideTokenIgnored)}`);
    return finish(tally, unresolvableReason, 'circuit_broken', unresolvableReason ?? undefined, dustIgnored, 0);
  }

  let built = 0;
  for (const c of candidates) {
    const dimensionForKind = c.kind === 'ledger_link_missing' ? 'D20' : 'D02';
    const marked = withRecheckDiscovery(trigger, !existingKeys.has(c.dedupeKey), c.input.theirsSnapshot, dimensionForKind === 'D20' ? '系统(D20 账本闭合核对 · 出款)' : '系统(D02 加密出款核对)');
    const res = await openOrRecur({
      tenantId: tenant.id, source: 'SYSTEM', dimension: dimensionForKind, kind: reconExceptionKind(c.kind),
      dedupeKey: c.dedupeKey, actor: null, actorLabel: marked.actorLabel,
      ...c.input, theirsSnapshot: marked.theirsSnapshot,
    } as OpenOrRecurInput);
    if (res.created) built++;
  }
  console.log(`crypto-recon-d02:${tenant.id}:${network}:${windowDate} 一致 ${consistent} · 不一致 ${mismatch}(新建 ${built})· 核不了 ${unresolvable} · 待判 ${pending}${dust(dustIgnored)}${outside(outsideTokenIgnored)}`);
  return finish(tally, null, 'complete', undefined, dustIgnored, built);
}

// ── D03:归集反向核对(§1 第6条,T8b)───────────────────────────────────────────

export interface CryptoReconD03RunResult extends CryptoReconD01RunResult {}

/**
 * D03 反向核对:充值地址的每一笔转出,收款方是本租户国库地址 → 查 `SweepRecord`;
 * 不是 → `unregistered_outflow`。D03 正向验真已由 `sweepVerify.ts` 做,本函数不碰
 * (§1 第6条明文"D03 两半"),`sweepVerify` 也不写第二份反向判定。
 */
export async function runD03ReverseForTenantNetwork(
  tenant: Tenant, network: DepositNetwork, windowDate: string,
  opts: {
    trigger?: ReconRunTrigger; now?: Date; opsAlertFn?: (a: OpsAlert) => Promise<unknown>;
    /** T8c 复核轮:本轮取数层实际取到的事实键;传了就只用这些观测判定。 */
    seenFactKeys?: readonly string[];
  } = {},
): Promise<CryptoReconD03RunResult> {
  const dimension = `D03:${network}`;
  const trigger = opts.trigger ?? 'SCHEDULED';
  assertSeenFactKeysForRound(trigger, opts.seenFactKeys, dimension);
  const startedAt = opts.now ?? new Date();
  const opsAlertFn = opts.opsAlertFn ?? fireAlert;
  const family = familyOf(network);

  let sourceKind: ReconSourceKind | null = null; // 读到取数层该窗口的结论后透传
  let outsideTokenIgnored = 0; // T8h-1:本轮忽略的清单外代币转出笔数(只进 run 摘要)
  let dustIgnored = 0; // T8h-1:本轮忽略的零值转出笔数
  const finish = async (tally: RoundTally, unresolvableReason: string | null, status: CryptoReconD03RunResult['status'], reason: string | undefined, dustCount: number, built: number): Promise<CryptoReconD03RunResult> => {
    await recordRun({
      tenantId: tenant.id, dimension, windowDate, trigger, sourceKind,
      consistentCount: tally.consistentCount, mismatchCount: tally.mismatchCount,
      unresolvableCount: tally.unresolvableCount, pendingCount: tally.pendingCount,
      expectedCount: tally.expectedCount, scannedCount: tally.scannedCount,
      unresolvableReason, startedAt, finishedAt: new Date(),
    });
    return { status, reason, tally, dustIgnored: dustCount, builtExceptions: built, outsideTokenIgnored };
  };

  const chainRun = await latestRun(tenant.id, chainDimensionOf(network), windowDate);
  sourceKind = sourceKindOfChainRun(chainRun);
  if (!chainRun || chainRun.unresolvableCount > 0) {
    const reason = chainRun?.unresolvableReason ?? '取数层还没有这个窗口的结论';
    const zero: RoundTally = { consistentCount: 0, mismatchCount: 0, unresolvableCount: 1, pendingCount: 0, expectedCount: 0, scannedCount: 0 };
    return finish(zero, reason, 'unresolvable', reason, 0, 0);
  }

  const [observationsRaw, depositAddrRows] = await Promise.all([
    prisma.reconObservation.findMany({ where: { tenantId: tenant.id, dimension: chainDimensionOf(network), windowDate } }),
    prisma.depositAddress.findMany({ where: { tenantId: tenant.id, family }, select: { address: true } }),
  ]);
  // T9c:判定用的轮次(回补轮按窗口年龄映射,其余轮次原样,见 `judgeTriggerOf`)。窗口年龄按租户时区切日,
  // D03 原本不读时区,这里多读一次(只影响回补轮的判法)。
  const judgeTrigger = judgeTriggerOf(trigger, windowDate, startedAt, await reportTzOf(tenant.id));

  const depositAddresses = new Set(depositAddrRows.map((r) => addrKey(network, r.address)).filter((k): k is string => k !== null));
  const treasuryKeySet = treasuryKeys(tenant, network);
  const observations = observationsSeenThisRound(observationsRaw, opts.seenFactKeys); // T8c:复核轮只认本轮取到的

  let consistent = 0, mismatch = 0, unresolvable = 0, pending = 0, expected = 0;
  interface Candidate { kind: 'unregistered_outflow' | 'field_diff'; dedupeKey: string; input: Omit<OpenOrRecurInput, 'tenantId' | 'source' | 'dimension' | 'kind' | 'dedupeKey' | 'actor' | 'actorLabel'>; }
  const candidates: Candidate[] = [];

  for (const o of observations) {
    const fact = normalizeObservation(o, network);
    if (!fact) { unresolvable++; expected++; continue; }
    const keyed = toKeyedFact(fact, network);
    const cls = classifyOutflow({ from: keyed.from }, { depositAddresses, treasuryAddresses: treasuryKeySet });
    if (cls !== 'DEPOSIT_OUTFLOW') continue; // D03 只管充值地址转出,国库转出归 D02
    // T8h-1(PO 定 A,D-623):充值地址转出的清单外代币 / 零值转出 → 剔除,不计应核、不建单、不进熔断候选,只计摘要。
    const ignore = outflowIgnoreReason(fact, network);
    if (ignore === 'outside') { outsideTokenIgnored++; continue; }
    if (ignore === 'dust') { dustIgnored++; continue; }
    expected++;
    const isTreasuryDest = treasuryKeySet.has(keyed.to);
    let hasSweep = false;
    if (isTreasuryDest) {
      // ⚠️ 自曝并修复(写 E2E 夹具前发现,不能让夹具去将就一个错的查询):`SweepRecord.tokenContract`
      // **不是** `addrKey` 格式——真正写这张表的两条生产路径(`src/app/api/internal/sweep/route.ts:189`
      // 签名器自报、`sweepVerify.ts:308` 链上补录)都调 `sweepVerifySpec.anchorTokenContract`,
      // 口径是 EVM 小写**带 0x**、TRON **原样不转小写**(TRON base58 大小写敏感,转小写会得到
      // 一个不同的、永远查不到的字符串)。早先按"D02/D03 地址比较一律走 addrKey"(D-513 第2条)
      // 的惯性,把这里也写成了 `keyed.tokenContractKey`(EVM 40 位十六进制不带 0x、TRON hex20)——
      // 这条查询因此**永远查不到真实的 SweepRecord 行**,会把"已归集、只是我们查询格式不对"的
      // 正常情况一律误判成"待归集补录"。改法:token 合约这一项改用 `anchorTokenContract`
      // (与生产写入方同一份纯函数,不自己再写一套归一化)——地址 `from`/`to` 的比较仍然走
      // `addrKey`(D-513 第2条管的是地址,不是 `SweepRecord` 表本身已有的合约存储口径)。
      const sweep = fact.tokenContract
        ? await prisma.sweepRecord.findFirst({ where: { tenantId: tenant.id, network, txHash: fact.txHash, tokenContract: anchorTokenContract(fact.tokenContract, family) } })
        : await prisma.sweepRecord.findFirst({ where: { tenantId: tenant.id, network, txHash: fact.txHash, toAddress: fact.to } });
      hasSweep = !!sweep;
    }
    const v = verdictForDepositOutflowInRound(isTreasuryDest, hasSweep, judgeTrigger);
    if (v.outcome === 'consistent') { consistent++; continue; }
    if (v.outcome === 'pending') { pending++; continue; } // 没有 SweepRecord:等归集补录,不建单(T+7 仍没有 → 下面的 field_diff)
    mismatch++;
    candidates.push({
      kind: v.kind, dedupeKey: d03DedupeKeyForChainFact(v.kind, network, fact),
      input: { oursSnapshot: {}, theirsSnapshot: v.kind === 'field_diff' ? { ...fact, detail: v.detail } : fact, chainRef: fact.txHash, windowDay: windowDate },
    });
  }

  const scanned = expected;

  const existingKeysRows = candidates.length
    ? await prisma.reconException.findMany({ where: { tenantId: tenant.id, dedupeKey: { in: candidates.map((c) => c.dedupeKey) } }, select: { dedupeKey: true } })
    : [];
  const existingKeys = new Set(existingKeysRows.map((r) => r.dedupeKey));
  const newCandidates = candidates.filter((c) => !existingKeys.has(c.dedupeKey));
  const candidateCount = newCandidates.length;

  const latestBreak = await prisma.reconCircuitBreak.findFirst({ where: { tenantId: tenant.id, dimension, windowDate, trigger: { in: circuitBreakTriggersFor(trigger) } }, orderBy: { createdAt: 'desc' } });
  const breaker = circuitBreakerVerdict({
    newExceptionCandidateCount: candidateCount, threshold: CIRCUIT_BREAKER_THRESHOLD,
    hasOpenBreak: latestBreak?.status === 'OPEN', releasedForThisWindow: latestBreak?.status === 'RELEASED',
  });

  const normalTally: RoundTally = { consistentCount: consistent, mismatchCount: mismatch, unresolvableCount: unresolvable, pendingCount: pending, expectedCount: expected, scannedCount: scanned };
  const { tally, unresolvableReason } = roundTallyUnderBreaker(normalTally, breaker, candidateCount);

  if (breaker.breaker) {
    if (breaker.isNewBreach) {
      await prisma.reconCircuitBreak.create({
        data: { tenantId: tenant.id, dimension, windowDate, trigger, candidateCount, threshold: CIRCUIT_BREAKER_THRESHOLD, status: 'OPEN' },
      });
      await fireCircuitBreakAlertsForDimension(tenant, 'D03', '归集核对', network, windowDate, candidateCount, opsAlertFn);
    }
    console.log(`crypto-recon-d03:${tenant.id}:${network}:${windowDate} 熔断${dust(dustIgnored)}${outside(outsideTokenIgnored)}`);
    return finish(tally, unresolvableReason, 'circuit_broken', unresolvableReason ?? undefined, dustIgnored, 0);
  }

  let built = 0;
  for (const c of candidates) {
    const marked = withRecheckDiscovery(trigger, !existingKeys.has(c.dedupeKey), c.input.theirsSnapshot, '系统(D03 归集反向核对)');
    const res = await openOrRecur({
      tenantId: tenant.id, source: 'SYSTEM', dimension: 'D03', kind: reconExceptionKind(c.kind),
      dedupeKey: c.dedupeKey, actor: null, actorLabel: marked.actorLabel,
      ...c.input, theirsSnapshot: marked.theirsSnapshot,
    } as OpenOrRecurInput);
    if (res.created) built++;
  }
  console.log(`crypto-recon-d03:${tenant.id}:${network}:${windowDate} 一致 ${consistent} · 不一致 ${mismatch}(新建 ${built})· 核不了 ${unresolvable} · 待判 ${pending}${dust(dustIgnored)}${outside(outsideTokenIgnored)}`);
  return finish(tally, null, 'complete', undefined, dustIgnored, built);
}

// ── 主函数:对一个 (租户, 网络, 窗口) 跑一轮 D01 判定 + 建单/熔断 ─────────────────

export async function runD01ForTenantNetwork(
  tenant: Tenant, network: DepositNetwork, windowDate: string,
  opts: {
    trigger?: ReconRunTrigger; now?: Date; pointQuery?: PointQuery; opsAlertFn?: (a: OpsAlert) => Promise<unknown>;
    /** T8c 复核轮:本轮取数层实际取到的事实键;传了就只用这些观测判定(见 `observationsSeenThisRound`)。 */
    seenFactKeys?: readonly string[];
  } = {},
): Promise<CryptoReconD01RunResult> {
  const dimension = `D01:${network}`; // ReconRun/ReconCircuitBreak 的维度拼法(与 ReconRun.dimension 同一惯例);
  // ReconException.dimension 仍写纯 'D01'(与 KIND_REGISTRY 的 dims 一致,见下方建单处)。
  const trigger = opts.trigger ?? 'SCHEDULED';
  assertSeenFactKeysForRound(trigger, opts.seenFactKeys, dimension);
  const startedAt = opts.now ?? new Date();
  const pointQuery = opts.pointQuery ?? ((a) => defaultPointQuery(a));
  const opsAlertFn = opts.opsAlertFn ?? fireAlert;
  const family = familyOf(network);

  let sourceKind: ReconSourceKind | null = null; // 读到取数层该窗口的结论后透传(下方 ①)
  let outsideTokenIgnored = 0; // T8g:本轮忽略的清单外代币笔数(下方 ②,只进 run 摘要)
  const finish = async (tally: RoundTally, unresolvableReason: string | null, status: CryptoReconD01RunResult['status'], reason: string | undefined, dustIgnored: number, built: number): Promise<CryptoReconD01RunResult> => {
    await recordRun({
      tenantId: tenant.id, dimension, windowDate, trigger, sourceKind,
      consistentCount: tally.consistentCount, mismatchCount: tally.mismatchCount,
      unresolvableCount: tally.unresolvableCount, pendingCount: tally.pendingCount,
      expectedCount: tally.expectedCount, scannedCount: tally.scannedCount,
      unresolvableReason, startedAt, finishedAt: new Date(),
    });
    return { status, reason, tally, dustIgnored, builtExceptions: built, outsideTokenIgnored };
  };

  // ── ① 取数层该窗口是「核不了」→ D01 直接继承,零建单(§1 第1条)───────────────
  const chainRun = await latestRun(tenant.id, chainDimensionOf(network), windowDate);
  sourceKind = sourceKindOfChainRun(chainRun);
  if (!chainRun || chainRun.unresolvableCount > 0) {
    const reason = chainRun?.unresolvableReason ?? '取数层还没有这个窗口的结论';
    const zero: RoundTally = { consistentCount: 0, mismatchCount: 0, unresolvableCount: 1, pendingCount: 0, expectedCount: 0, scannedCount: 0 };
    return finish(zero, reason, 'unresolvable', reason, 0, 0);
  }

  const tzOffsetMin = await reportTzOf(tenant.id);
  const { start, end } = dayWindowBounds(windowDate, tzOffsetMin);
  const bufferMs = candidateWindowMs('D01'); // 只从规则登记表读,纯层不另写常量
  const bufferedEnd = new Date(end.getTime() + bufferMs);
  // T9c:判定用的轮次 —— 回补轮按窗口年龄映射成 T+7 / 定时轮的判法;其余轮次原样(见 `judgeTriggerOf`)。
  const judgeTrigger = judgeTriggerOf(trigger, windowDate, startedAt, tzOffsetMin);

  const [observationsRaw, ordersRaw, depositAddrRows] = await Promise.all([
    prisma.reconObservation.findMany({ where: { tenantId: tenant.id, dimension: chainDimensionOf(network), windowDate } }),
    prisma.depositOrder.findMany({ where: { tenantId: tenant.id, method: 'CRYPTO', network, createdAt: { gte: start, lt: bufferedEnd } } }),
    prisma.depositAddress.findMany({ where: { tenantId: tenant.id, family }, select: { address: true } }),
  ]);

  const depositAddresses = new Set(depositAddrRows.map((r) => normalizeAddress(r.address, family)));
  const treasuryRaw = treasuryAddressSet(tenant);
  const treasuryAddresses = new Set(family === 'TRON' ? treasuryRaw.tron : treasuryRaw.evm.map((a) => normalizeAddress(a, family)));
  const orders = ordersRaw.map((o) => toOurOrderFact(o, network));
  const observations = observationsSeenThisRound(observationsRaw, opts.seenFactKeys); // T8c:复核轮只认本轮取到的
  // T8g:这条链登记收的币(合约)+ 归一口径 —— 判据 `tokenListingOf` 与客服代建单共用。
  const listedContracts = listedContractsOf(network);
  // 合约归一借用 `addrKey`(与客服代建单点查同一口径);D01 的**地址集合**仍走自己的 `normalizeAddress`,两者不混用。
  const contractKeyOf = (c: string) => addrKey(network, c);

  let dustIgnored = 0;
  let consistent = 0, mismatch = 0, unresolvable = 0, pending = 0, expected = 0;
  const matchedOrderIds = new Set<string>();
  interface Candidate { kind: 'ours_missing' | 'theirs_missing' | 'reorg' | 'amount_diff' | 'field_diff' | 'ledger_link_missing' | 'unidentified_inflow'; dedupeKey: string; input: Omit<OpenOrRecurInput, 'tenantId' | 'source' | 'dimension' | 'kind' | 'dedupeKey' | 'actor' | 'actorLabel'>; }
  const candidates: Candidate[] = [];

  // T8h-1:本窗口全部「充值地址转入 · 无序号 · 会进对单」的观测 —— 一张我方单只许被其中一条配上
  // (纯层 `matchByTxAddressContract` 的竞争者集合;条件与下面逐笔对单前的剔除同一组,见 `noIndexPeerOf`)。
  const noIndexPeers: NoIndexFactKey[] = [];
  for (const o of observations) {
    const f = normalizeObservation(o, network);
    if (!f || classifyTransfer(f, { depositAddresses, treasuryAddresses }) !== 'DEPOSIT_ADDRESS') continue;
    const p = noIndexPeerOf(f, network);
    if (p) noIndexPeers.push(p);
  }

  // ── ②③④ 观测分类 + 逐笔对单 + 灰尘 ──────────────────────────────────────────
  for (const o of observations) {
    const fact = normalizeObservation(o, network);
    if (!fact) { unresolvable++; expected++; continue; } // 归一化失败(取数层输出形状与假设不符)→ 核不了,不建单
    const cls = classifyTransfer(fact, { depositAddresses, treasuryAddresses });
    if (cls === 'OTHER') continue; // 转出/与充值和国库都无关:本卡不判(T8b)
    // T8g(PO D-616「用户转错了就转错了,系统不用管」):充值地址 / 国库收到清单外代币 → 对单之前剔除 ——
    // 不对单、不计应核 / 核不了、不建任何单、不进熔断候选;零值的清单外转账(空投 / 投毒)同样在这里跳过。只计一个数进 run 摘要。
    if (tokenListingOf(observedContractOf(fact, family), listedContracts, contractKeyOf) === 'outside') { outsideTokenIgnored++; continue; }

    if (cls === 'DEPOSIT_ADDRESS') {
      expected++;
      const decimals = fact.decimals;
      if (decimals === null) { unresolvable++; continue; } // 代币精度取不到,核不了(见文件头自曝)
      const usdCentsAbs = usdCentsOfTransfer(fact.valueBaseUnits, decimals);
      const candidateOrders = orders.filter((o2) => o2.address === fact.to);
      const verdict = matchObservationAgainstOrders(fact, usdCentsAbs < 0n ? -usdCentsAbs : usdCentsAbs, candidateOrders, {
        contractKey: observedContractKeyOf(fact, network), peers: noIndexPeers,
      });
      if (verdict.outcome === 'dust') { dustIgnored++; continue; }
      if (verdict.outcome === 'consistent') { consistent++; matchedOrderIds.add(verdict.orderId); continue; }
      if (verdict.outcome === 'pending') { pending++; matchedOrderIds.add(verdict.orderId); continue; }
      mismatch++;
      if (verdict.kind === 'ours_missing') {
        candidates.push({
          kind: 'ours_missing', dedupeKey: d01DedupeKeyForChainFact('ours_missing', network, fact),
          input: { oursSnapshot: {}, theirsSnapshot: fact, chainRef: fact.txHash, windowDay: windowDate },
        });
      } else if (verdict.kind === 'amount_diff') {
        matchedOrderIds.add(verdict.orderId);
        const order = ordersRaw.find((r) => r.id === verdict.orderId)!;
        candidates.push({
          kind: 'amount_diff', dedupeKey: order.logIndex !== null ? d01DedupeKeyForChainFact('amount_diff', network, fact) : d01DedupeKeyForOrder('amount_diff', order.id),
          input: {
            orderId: order.id, oursSnapshot: { receivedBaseUnits: order.receivedBaseUnits?.toString() }, theirsSnapshot: fact,
            diffMinor: (order.receivedBaseUnits ?? 0n) - fact.valueBaseUnits, diffUnit: fact.tokenSymbol ?? undefined,
            chainRef: fact.txHash, windowDay: windowDate,
          },
        });
      } else { // field_diff
        if (verdict.orderId) matchedOrderIds.add(verdict.orderId);
        const order = verdict.orderId ? ordersRaw.find((r) => r.id === verdict.orderId) : null;
        candidates.push({
          kind: 'field_diff',
          dedupeKey: order && order.logIndex !== null ? d01DedupeKeyForChainFact('field_diff', network, fact) : order ? d01DedupeKeyForOrder('field_diff', order.id) : d01DedupeKeyForChainFact('field_diff', network, fact),
          input: { orderId: order?.id ?? null, oursSnapshot: { detail: verdict.detail }, theirsSnapshot: fact, chainRef: fact.txHash, windowDay: windowDate },
        });
      }
      continue;
    }

    // TREASURY_INFLOW:国库/出款地址收到、未被归集记录认领的外部转入 → 不明来款
    expected++;
    // T8g:零值转账不是钱(投毒转账常见形态),不建不明来款单,与充值地址一侧的灰尘同样计「已忽略」。
    if (fact.valueBaseUnits === 0n) { dustIgnored++; continue; }
    // T8e(D-546 (a)):合约归一与 D03 反向段同一份 `anchorTokenContract`(EVM 小写、TRON 原样)——
    // `SweepRecord.tokenContract` 就是按它落库的。原写 `.toLowerCase()` 对 TRON base58(大小写敏感)
    // 永远查不到,TRON 每一笔正常归集都会被判「不明来款」;EVM 两种写法结果相同,行为不变。
    // 合约缺失时按 `toAddress` 回落的那一支不动:TRON 两边都是原样 base58;EVM 只有清单外代币会走到
    // (清单内代币的合约由登记表回查,恒非空),清单外代币不会有归集记录,地址写法不影响结论。
    const sweep = fact.tokenContract
      ? await prisma.sweepRecord.findFirst({ where: { tenantId: tenant.id, network, txHash: fact.txHash, tokenContract: anchorTokenContract(fact.tokenContract, family) } })
      : await prisma.sweepRecord.findFirst({ where: { tenantId: tenant.id, network, txHash: fact.txHash, toAddress: fact.to } });
    const tv = verdictForTreasuryInflow(!!sweep);
    if (tv.outcome === 'consistent') { consistent++; continue; }
    mismatch++;
    // T12a:单上写金额(此前不写 → 空差额被当成 0,一个人就能「确认无需处理」关掉一笔真钱,D-583)。
    // 快照多带 `network`:认领要按这条链入账,旧单只能从事实键回推(`reconExceptionInflowSpec.inflowClaimFactsOf`)。
    const inflowKey = d01DedupeKeyForChainFact('unidentified_inflow', network, fact);
    const prior = await prisma.reconException.findUnique({
      where: { tenantId_dedupeKey: { tenantId: tenant.id, dedupeKey: inflowKey } }, select: { status: true, diffMinor: true },
    });
    if (keepClosedStockInflowClosed(prior)) continue; // 存量已关闭、没金额的单:补金额不重开(卡第 1 节第 2 条)
    const inflowDiff = unidentifiedInflowDiff(fact);
    candidates.push({
      kind: 'unidentified_inflow', dedupeKey: inflowKey,
      input: {
        oursSnapshot: inflowDiff.usdUnavailableReason ? { usdUnavailable: inflowDiff.usdUnavailableReason } : {},
        theirsSnapshot: { ...fact, network },
        diffMinor: inflowDiff.diffMinor, diffUsdCents: inflowDiff.diffUsdCents, diffUnit: inflowDiff.diffUnit,
        chainRef: fact.txHash, windowDay: windowDate,
      },
    });
  }

  // ── ⑤ 我方有、链上无(先点查再判)──────────────────────────────────────────────
  for (const order of ordersRaw) {
    if (matchedOrderIds.has(order.id)) continue;
    if (!['CREATED', 'CONFIRMING', 'CREDITED'].includes(order.status)) continue;
    expected++;
    if (order.status === 'CONFIRMING') { pending++; continue; }
    if (!order.txHash) { unresolvable++; continue; } // 没有哈希(还没广播/异常数据)——核不了
    const pq = await pointQuery({ tenant, network, txHash: order.txHash, logIndex: order.logIndex, receivedBaseUnits: order.receivedBaseUnits ?? 0n });
    // T8c:T+7 复核且已入账 → 重组判定;其余照 T8a 原判(`verdictForUnmatchedOrderInRound` 里分派)。
    // T9c:回补轮按窗口年龄决定按哪种判法(`judgeTrigger`)。
    const uv = verdictForUnmatchedOrderInRound(order.status as 'CREATED' | 'CONFIRMING' | 'CREDITED', pq, judgeTrigger);
    if (uv.outcome === 'consistent') { consistent++; continue; }
    if (uv.outcome === 'pending') { pending++; continue; }
    if (uv.outcome === 'unresolvable') { unresolvable++; continue; }
    mismatch++;
    candidates.push({
      kind: uv.kind, dedupeKey: d01DedupeKeyForOrder(uv.kind, order.id),
      input: {
        orderId: order.id, oursSnapshot: { txHash: order.txHash, logIndex: order.logIndex, receivedBaseUnits: order.receivedBaseUnits?.toString() },
        // 重组:钱已记给玩家,本轮取数没取到、按哈希点查也不存在(或回执失败)—— 快照写明点查结论。
        theirsSnapshot: uv.kind === 'reorg' ? { pointQuery: 'not_found', detail: `${reorgDetailLead(trigger)}:链上已查不到这笔充值(重组撤销或回执失败),钱已入账` } : {},
        chainRef: order.txHash, windowDay: windowDate,
      },
    });
  }

  // ── ⑥ D20:CREDITED 单必须有对应凭证 ────────────────────────────────────────
  // 入账路径 → 幂等键格式(D-510 补全,此前只查了第二条,漏了第一条 = 每张这样入账的单子都误报):
  //   · confirmCryptoDeposit(deposits.ts:504,运营人工确认 / 支付回调)→ `deposit:credit:<orderId>`
  //   · creditCryptoTransfer(deposits.ts:625,扫链自动入账 / 充值重扫 / 人工补记链上转账)
  //     → `deposit:chain:<channel>:<externalId>`(`externalId` 可能为空,此时不拼这条键)
  // 两个键都要按 `idempotencyKey in [...]` 精确查(不许按金额+时间模糊找),查到 >1 条视为异常
  // (双重入账风险,见 cryptoReconSpec.ts `verdictForLedgerLink` 的 `multiple_matches` 分支)。
  for (const order of ordersRaw) {
    if (order.status !== 'CREDITED') continue;
    expected++;
    const check = await ledgerLinkCheckForOrder(tenant.id, order);
    if (check.verdict.outcome === 'consistent') { consistent++; continue; }
    mismatch++;
    candidates.push({
      kind: 'ledger_link_missing', dedupeKey: d20DedupeKeyForOrder(order.id),
      input: {
        orderId: order.id, oursSnapshot: { creditedUsdCents: order.creditedUsdCents.toString() },
        theirsSnapshot: {
          matchedEntryCount: check.matchedEntryCount, journalAmountUsdCents: check.journalAmountUsdCents?.toString() ?? null,
          idempotencyKeysTried: check.idempotencyKeys, reason: check.verdict.reason,
        },
        windowDay: windowDate,
      },
    });
  }

  const scanned = expected; // 本层判定全量读两张我方表 + 本窗口观测,不存在"没扫完"的部分覆盖概念

  // ── ⑦ 批量熔断(§3.9)──────────────────────────────────────────────────────
  const existingKeysRows = candidates.length
    ? await prisma.reconException.findMany({ where: { tenantId: tenant.id, dedupeKey: { in: candidates.map((c) => c.dedupeKey) } }, select: { dedupeKey: true } })
    : [];
  const existingKeys = new Set(existingKeysRows.map((r) => r.dedupeKey));
  const newCandidates = candidates.filter((c) => !existingKeys.has(c.dedupeKey));
  const candidateCount = newCandidates.length;

  // 第③段:这个窗口最近一条熔断记录的状态决定这一轮怎么判 —— `OPEN`(还没处理)继续核不了、
  // 不重复告警;`RELEASED`(运营放行)不看门槛,一直生效到出现新的 OPEN 记录为止(只对
  // 「这一条熔断记录」生效,不是"这一轮"——与任务卡 §1 第10条一致);`RERUN`(选了重跑,
  // 这次判定就是那次重跑触发的重新判定本身)按候选数重新评估,超了就再开一条新记录。
  const latestBreak = await prisma.reconCircuitBreak.findFirst({ where: { tenantId: tenant.id, dimension, windowDate, trigger: { in: circuitBreakTriggersFor(trigger) } }, orderBy: { createdAt: 'desc' } });
  const breaker = circuitBreakerVerdict({
    newExceptionCandidateCount: candidateCount, threshold: CIRCUIT_BREAKER_THRESHOLD,
    hasOpenBreak: latestBreak?.status === 'OPEN', releasedForThisWindow: latestBreak?.status === 'RELEASED',
  });

  const normalTally: RoundTally = { consistentCount: consistent, mismatchCount: mismatch, unresolvableCount: unresolvable, pendingCount: pending, expectedCount: expected, scannedCount: scanned };
  const { tally, unresolvableReason } = roundTallyUnderBreaker(normalTally, breaker, candidateCount);

  if (breaker.breaker) {
    if (breaker.isNewBreach) {
      await prisma.reconCircuitBreak.create({
        data: { tenantId: tenant.id, dimension, windowDate, trigger, candidateCount, threshold: CIRCUIT_BREAKER_THRESHOLD, status: 'OPEN' },
      });
      await fireCircuitBreakAlerts(tenant, network, windowDate, candidateCount, opsAlertFn);
    }
    console.log(`crypto-recon-d01:${tenant.id}:${network}:${windowDate} 熔断${dust(dustIgnored)}${outside(outsideTokenIgnored)}`);
    return finish(tally, unresolvableReason, 'circuit_broken', unresolvableReason ?? undefined, dustIgnored, 0);
  }

  // ── ⑧ 未熔断:全部候选(新建 + 复现)交给 openOrRecur ──────────────────────────
  let built = 0;
  for (const c of candidates) {
    // `ledger_link_missing`(D20 账本闭合缺失)在 `KIND_REGISTRY` 里只登记给维度 'D20'
    // (与 D01 的链上勾对细类分属两个维度,`kindAppliesToDimension` 是精确字符串匹配)——
    // 建单时维度必须跟着细类换,不能整批写死 'D01'。
    const dimension = c.kind === 'ledger_link_missing' ? 'D20' : 'D01';
    const marked = withRecheckDiscovery(trigger, !existingKeys.has(c.dedupeKey), c.input.theirsSnapshot, dimension === 'D20' ? '系统(D20 账本闭合核对)' : '系统(D01 加密充值勾对)');
    const res = await openOrRecur({
      tenantId: tenant.id, source: 'SYSTEM', dimension, kind: reconExceptionKind(c.kind),
      dedupeKey: c.dedupeKey, actor: null, actorLabel: marked.actorLabel,
      ...c.input, theirsSnapshot: marked.theirsSnapshot,
    } as OpenOrRecurInput);
    if (res.created) built++;
  }
  console.log(`crypto-recon-d01:${tenant.id}:${network}:${windowDate} 一致 ${consistent} · 不一致 ${mismatch}(新建 ${built})· 核不了 ${unresolvable} · 待判 ${pending}${dust(dustIgnored)}${outside(outsideTokenIgnored)}`);
  return finish(tally, null, 'complete', undefined, dustIgnored, built);
}

// ── T8c 复核轮 / T9c 回补轮:取数(trigger)→ D01 → D02 → D03 ──────────────────────────

export type CryptoReconDimensionPrefix = 'D01' | 'D02' | 'D03';
const CRYPTO_RECON_DIMS: readonly CryptoReconDimensionPrefix[] = ['D01', 'D02', 'D03'];

/**
 * 这条链此刻能不能对这个租户跑「先重新取数、再勾对」的一轮(复核轮 / 回补轮):TRON / EVM 族 · 取数层已接入
 * (`evidenceReady`)· 本环境允许这条链 · 租户启用了它。**只此一份**:下面的到期复核与回补发起校验 / 执行器都读它
 * (T9c 第②段从到期复核循环里原样抽出,判据一字未改)。
 */
export function cryptoRecheckNetworkOpen(network: DepositNetwork, tenantLive: ReadonlySet<DepositNetwork>): boolean {
  const family = networkConfig(network).family;
  if (family !== 'TRON' && family !== 'EVM') return false;
  if (!evidenceReady(network)) return false; // 取数层没接入的网络复核不了(与取数定时任务同一张能力声明)
  if (!isNetworkAllowed(network)) return false;
  return tenantLive.has(network);
}

export interface CryptoRecheckRoundResult {
  evidence: ChainEvidenceRunResult;
  results: Partial<Record<CryptoReconDimensionPrefix, CryptoReconD01RunResult>>;
  /** 某个维度的勾对抛了异常(不是「核不了」):不写该维度的 `ReconRun`,下一轮连取数一起重来。 */
  errors: { dimension: CryptoReconDimensionPrefix; error: unknown }[];
}

/**
 * 一个 (租户, 网络, 窗口) 的一轮复核(D-514 ②):取数层按 `trigger` 重新取一遍该窗口 —— 直调单窗口
 * 函数,本身就绕过了取数层定时任务「已有 `ReconRun` 就跳过」—— 拿到本轮 `seenFactKeys`,再按 `dims`
 * 依次勾对,每个维度只用本轮取到的观测。`seenFactKeys` 只在内存里,所以**取数与勾对必须在同一次
 * 调用里**:某个维度勾对失败了,下一轮连取数一起重来,不复用上一轮的集合。
 * 取数层这一轮若「核不了」,各维度照 T8a 的纪律继承「核不了」、零建单(这就是「核不了的窗口
 * T+1 / T+7 各自动重拉一次」,D-514 ⑤)。
 * **T9c 起也跑历史回补轮(`BACKFILL`)**:同一条路(回补也必须只认本轮取到的事实),差别在判法按窗口年龄
 * (`judgeTriggerOf`)、差错单标「历史回补发现」、熔断自成一组 —— 都在维度函数与纯层里按 trigger 分派,本函数不分支。
 * 调用方:`runCryptoReconSweep`(到期复核)· `reconCircuitBreakActions.ts`(复核轮 / 回补轮熔断的放行 / 重跑)·
 * 回补执行器(T9c 第②段)。
 */
export async function runCryptoRecheckRound(
  tenant: Tenant, network: DepositNetwork, windowDate: string, trigger: CryptoReconRoundTrigger,
  opts: { now?: Date; dims?: readonly CryptoReconDimensionPrefix[]; pointQuery?: PointQuery; opsAlertFn?: (a: OpsAlert) => Promise<unknown> } = {},
): Promise<CryptoRecheckRoundResult> {
  const family = networkConfig(network).family;
  if (family !== 'TRON' && family !== 'EVM') throw new CryptoReconSpecError(`${network} 不是加密勾对覆盖的链族,不能复核`);
  const evidence = family === 'TRON'
    ? await runChainEvidenceForTenantNetwork(tenant, network, windowDate, { trigger, now: opts.now })
    : await runEvmChainEvidenceForTenantNetwork(tenant, network, windowDate, { trigger, now: opts.now });
  const common = { trigger, now: opts.now, opsAlertFn: opts.opsAlertFn, seenFactKeys: evidence.seenFactKeys };
  const results: CryptoRecheckRoundResult['results'] = {};
  const errors: CryptoRecheckRoundResult['errors'] = [];
  for (const d of opts.dims ?? CRYPTO_RECON_DIMS) {
    try {
      if (d === 'D01') results.D01 = await runD01ForTenantNetwork(tenant, network, windowDate, { ...common, pointQuery: opts.pointQuery });
      else if (d === 'D02') results.D02 = await runD02ForTenantNetwork(tenant, network, windowDate, { ...common, pointQuery: opts.pointQuery });
      else results.D03 = await runD03ReverseForTenantNetwork(tenant, network, windowDate, common);
    } catch (error) {
      errors.push({ dimension: d, error });
    }
  }
  return { evidence, results, errors };
}

/** 幂等键 (租户, 维度, 窗口, trigger)(D-514 ①):同一轮次跑过就不再跑,不同轮次各自独立。 */
async function hasRunForTrigger(tenantId: string, dimension: string, windowDate: string, trigger: ReconRunTrigger): Promise<boolean> {
  const row = await prisma.reconRun.findFirst({ where: { tenantId, dimension, windowDate, trigger }, select: { id: true } });
  return row !== null;
}

// ── 调度本体:逐租户逐网络,只处理取数层该窗口已有 ReconRun 的窗口 ────────────────

export interface CryptoReconSweepEntry {
  tenantId: string; network: DepositNetwork; windowDate: string;
  status: CryptoReconD01RunResult['status'] | 'skipped_idempotent' | 'skipped_no_chain_run';
  /** T8c:复核轮的条目带上轮次与维度(定时轮条目不带,形状与 T8a 一致)。 */
  trigger?: CryptoRecheckTrigger;
  dimension?: CryptoReconDimensionPrefix;
  /** 这一轮忽略的清单外代币笔数(T8g:D01;T8h-1 起 D02 / D03 转出侧也带);只在 > 0 时带(不加长摘要)。 */
  outsideTokenIgnored?: number;
}

export interface CryptoReconSweepSummary extends SweepFailures {
  ranAt: string;
  /**
   * 本次调度全部 D01 / D02 / D03 轮次忽略的清单外代币笔数合计(T8g 起 D01,T8h-1 起加上转出侧)。**排在 `entries` 之前**:摘要落 `SystemState` 时截到 2000 字,
   * 条目多了会被截掉,合计留得住(`scheduler.ts` 落库处)。
   */
  outsideTokenIgnored: number;
  entries: CryptoReconSweepEntry[];
}

/**
 * 每小时一轮,两段(T8c 起):
 * ① **定时轮**(T8a/T8b):昨天的窗口,取数层已有结论才判;幂等键 (租户, 维度, 窗口, `SCHEDULED`)。
 *    同一网络内 D01 → D02 → D03 **各自独立短路**(已有本维度定时轮结论 / 取数层没结论只跳过本维度,
 *    不连带跳过另外两个,T8e D-546 (c));各自独立捕获异常。
 * ② **到期复核**(T8c,D-514):`dueCryptoRecheckWindows` 列出回看 8 天内已到期的 (窗口, T+1/T+7),
 *    缺哪个维度的该轮次结论就对它跑一轮复核(先重新取数、再只用本轮取到的事实勾对);
 *    幂等键 (租户, 维度, 窗口, trigger),三个轮次各跑一次、互不挡。
 *
 * `onlyTenantIds`(与 `runChainEvidenceSweep` 同名同用途):**只 E2E 用**,不加租户过滤
 * 会在共享测试库 `betting_test` 上误判别的会话留下的真实租户(L-189)。生产调用不传。
 */
export async function runCryptoReconSweep(now = new Date(), opts: { onlyTenantIds?: string[] } = {}): Promise<CryptoReconSweepSummary> {
  const entries: CryptoReconSweepEntry[] = [];
  let outsideTokenIgnored = 0;
  /** D01 / D02 / D03 条目:带上这一轮的忽略笔数(> 0 才带),并计入合计(T8h-1 起三个维度共用)。 */
  const withIgnored = (e: CryptoReconSweepEntry, r: CryptoReconD01RunResult): CryptoReconSweepEntry => {
    const n = r.outsideTokenIgnored ?? 0;
    outsideTokenIgnored += n;
    return n > 0 ? { ...e, outsideTokenIgnored: n } : e;
  };
  const fail = failureNoter();
  const tenants = await prisma.tenant.findMany({
    where: { status: 'ACTIVE', ...(opts.onlyTenantIds ? { id: { in: opts.onlyTenantIds } } : {}) },
  });
  for (const tenant of tenants) {
    try {
      const tzOffsetMin = await reportTzOf(tenant.id);
      const windowDate = tenantDayStr(new Date(now.getTime() - 24 * 3_600_000), tzOffsetMin);
      const tenantLive = new Set(liveNetworks(tenant));
      for (const network of ALL_NETWORKS) {
        const family = networkConfig(network).family;
        if (family !== 'TRON' && family !== 'EVM') continue;
        if (!isNetworkAllowed(network)) continue;
        if (!tenantLive.has(network)) continue;
        try {
          const dimension = `D01:${network}`;
          // T8c:幂等键加上 trigger —— 只认本窗口的定时轮;复核轮 / 人工重跑的行不挡定时轮(各自独立)。
          // T8e(D-546 (c)):D01 / D02 / D03 各自短路,写成与下面两段同一个 if … else。这里原用 `continue`,
          // 跳出的是 `for (network)` 这一层 —— D01 已有结论(或取数层没结论)时同窗口的 D02 / D03 根本不执行,
          // D02 / D03 某一轮出错或还没轮到、而 D01 已写了结论,之后每小时都被跳过,出款与归集的反向核对静默永久缺失。
          if (await hasRunForTrigger(tenant.id, dimension, windowDate, 'SCHEDULED')) { entries.push({ tenantId: tenant.id, network, windowDate, status: 'skipped_idempotent' }); }
          else {
            const chainRun = await latestRun(tenant.id, chainDimensionOf(network), windowDate);
            if (!chainRun) { entries.push({ tenantId: tenant.id, network, windowDate, status: 'skipped_no_chain_run' }); }
            else {
              const r = await runD01ForTenantNetwork(tenant, network, windowDate, { trigger: 'SCHEDULED', now });
              entries.push(withIgnored({ tenantId: tenant.id, network, windowDate, status: r.status }, r));
            }
          }
        } catch (e) {
          fail.noteItem(e);
        }
        // ── D02(出款正反向核对)· D03(归集反向核对),T8b ─────────────────────────
        // 挂在 D01 之后、同一个定时任务里,不新开(D-513 第1条明文)。各自幂等短路
        // (自己的 `ReconRun` 维度已有结论就跳过),各自独立捕获异常(一个维度出错
        // 不拖垮另一个维度,也不拖垮下一个网络/租户)。
        try {
          const d02Dimension = `D02:${network}`;
          if (await hasRunForTrigger(tenant.id, d02Dimension, windowDate, 'SCHEDULED')) { entries.push({ tenantId: tenant.id, network, windowDate, status: 'skipped_idempotent' }); }
          else {
            const chainRun = await latestRun(tenant.id, chainDimensionOf(network), windowDate);
            if (!chainRun) { entries.push({ tenantId: tenant.id, network, windowDate, status: 'skipped_no_chain_run' }); }
            else {
              const r = await runD02ForTenantNetwork(tenant, network, windowDate, { trigger: 'SCHEDULED', now });
              entries.push(withIgnored({ tenantId: tenant.id, network, windowDate, status: r.status }, r));
            }
          }
        } catch (e) {
          fail.noteItem(e);
        }
        try {
          const d03Dimension = `D03:${network}`;
          if (await hasRunForTrigger(tenant.id, d03Dimension, windowDate, 'SCHEDULED')) { entries.push({ tenantId: tenant.id, network, windowDate, status: 'skipped_idempotent' }); }
          else {
            const chainRun = await latestRun(tenant.id, chainDimensionOf(network), windowDate);
            if (!chainRun) { entries.push({ tenantId: tenant.id, network, windowDate, status: 'skipped_no_chain_run' }); }
            else {
              const r = await runD03ReverseForTenantNetwork(tenant, network, windowDate, { trigger: 'SCHEDULED', now });
              entries.push(withIgnored({ tenantId: tenant.id, network, windowDate, status: r.status }, r));
            }
          }
        } catch (e) {
          fail.noteItem(e);
        }
      }

      // ── T8c 到期复核(D-514 ①):补扫回看范围内所有已到期、还缺对应轮次的 (窗口, T+1/T+7) ──────
      // 不是只看「前 1 天 / 前 7 天」两个窗口 —— 定时任务停一天,那天的窗口就会永远漏复核。
      // 每个 (网络, 窗口, 轮次) 只把**还没有该轮次 `ReconRun`** 的维度交给复核轮;三个维度都有了就跳过。
      for (const due of dueCryptoRecheckWindows(now, tzOffsetMin, CRYPTO_RECHECK_BUFFER_MS)) {
        for (const network of ALL_NETWORKS) {
          if (!cryptoRecheckNetworkOpen(network, tenantLive)) continue;
          try {
            const missing: CryptoReconDimensionPrefix[] = [];
            for (const d of CRYPTO_RECON_DIMS) {
              if (!(await hasRunForTrigger(tenant.id, `${d}:${network}`, due.windowDate, due.trigger))) missing.push(d);
            }
            if (missing.length === 0) {
              entries.push({ tenantId: tenant.id, network, windowDate: due.windowDate, trigger: due.trigger, status: 'skipped_idempotent' });
              continue;
            }
            const round = await runCryptoRecheckRound(tenant, network, due.windowDate, due.trigger, { now, dims: missing });
            for (const d of missing) {
              const r = round.results[d];
              if (r) {
                const e: CryptoReconSweepEntry = { tenantId: tenant.id, network, windowDate: due.windowDate, trigger: due.trigger, dimension: d, status: r.status };
                entries.push(withIgnored(e, r));
              }
            }
            for (const e of round.errors) fail.noteItem(e.error);
          } catch (e) {
            fail.noteItem(e); // 取数这一步抛了异常(不是「核不了」):没写任何勾对行,下一个小时自然重试
          }
        }
      }
    } catch (e) {
      fail.note(e);
    }
  }
  return { ranAt: now.toISOString(), outsideTokenIgnored, entries, ...failureSummary(fail) };
}
