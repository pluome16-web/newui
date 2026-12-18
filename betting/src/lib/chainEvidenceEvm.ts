import 'server-only';
import { ethers } from 'ethers';
import type { DepositNetwork, Tenant, ReconRunTrigger } from '@prisma/client';
import { prisma } from './prisma';
import { networkConfig, ALL_NETWORKS, familyOf } from './networks';
import { tenantRpcUrl, treasuryAddressSet, tenantEtherscanApiKey } from './custody';
import { reportTzOf } from './reportTz';
import { recordObservation, recordRun, recordSourceAttempt } from './reconEvidence';
import { firstBlockAtOrAfter, type BlockTimestampFetcher } from './evmBlockTime';
import { thirdPartyReady } from './reconChannelCapability';
import {
  dimensionOf, sourceKeyOf, thirdPartySourceKeyOf, dayWindowBounds, windowVerdictEvm, derivationIndexContinuity,
  groupEvmAddresses, DEFAULT_EVM_SLICE_BLOCKS, nextEvmSliceStep, evidenceScanCapacityDetail, scanPlanReasonSuffix,
  type EvmSliceStrategy,
} from './chainEvidenceSpec';
import { resolveEvidenceScanPlan, scanPlanSummaryOf, type ChainEvidenceRunResult, type ChainEvidenceScanPlanSummary } from './chainEvidenceShared';
import { fetchEtherscanTransfersForAddress } from './chainEvidenceEtherscan';
import { chainEvidenceRate } from './chainEvidenceRateConfig';

/**
 * **链上独立取数 · EVM 同源(IO 层)**(战役「对账优化」T7e,D-494)。`server-only`。
 * 与 `chainEvidence.ts`(TRON)同一条独立性边界(见该文件头部)——本文件同样**刻意不 import**
 * `src/integrations/chainWatcher.ts`,只 import 读配置的函数;`test/reconExceptionImportGuard.test.ts`
 * 的入口正则 `chainEvidence.*\.ts` 覆盖本文件。
 *
 * ── EVM 与 TRON 的三处根本不同(任务卡第 1 节)──────────────────────────────────
 * 1. 没有「按地址查转账」的接口:用 `eth_getLogs` 按区块区间查 Transfer 事件,地址放进
 *    topic 过滤(收:topic2,付:topic1),每组 ≤ 200 个地址(`groupEvmAddresses`)。
 * 2. 日窗要先换算成区块区间:按区块时间戳二分(`evmBlockTime.firstBlockAtOrAfter`,
 *    D-494① 从 `payoutProbe.ts` 抽出的中立文件,算法逐字不变)。
 * 3. Arbitrum 每天约 34.56 万块,是 Ethereum 的 48 倍——两种切法(D-494⑤)都实现成可切换
 *    的策略,默认值由主网实测选定(见 `docs/campaigns/2026-09-02-对账优化/verify/t07e/实测记录.md`)。
 *
 * ── 必扫集 / 轮转 / 地址集连续性 / 「取全了」的四条判据全部复用 T7a 的纯层
 * (`chainEvidenceSpec.ts`),EVM 只在其上叠加确认数这一条(`windowVerdictEvm`)。
 * `familyOf(network) === 'EVM'` 的三条链(ETHEREUM / ARBITRUM / ARBITRUM_SEPOLIA)
 * **共用同一份地址表**(`DepositAddress.family = 'EVM'`)——与 TRON 主网/Nile 共用一份
 * 地址表同一个道理(D-486 的 `familyOf` 做法),不是各链各自登记地址。
 */

/**
 * 一轮里留给 EVM `getLogs` 请求的预算(D-494⑥,独立常量,不与 TRON 的
 * `CHAIN_EVIDENCE_REQUEST_BUDGET` 共享——两条家族的"一次请求做多少事"完全不同:
 * TRON 一次请求翻一页最多 200 条,EVM 一次请求覆盖一段区块 × 一组地址 × 一个方向)。
 * 用完即停,没扫到的计入覆盖率缺口。**不新建节流闸**(D-494⑥,接受的风险,见回报)。
 * env `EVM_CHAIN_EVIDENCE_REQUEST_BUDGET`,默认 400,每次现读(T7d,填错回落默认 + 告警,见 `chainEvidenceRateConfig.ts`)。
 */
function evmChainEvidenceRequestBudget(): number {
  return chainEvidenceRate('EVM_CHAIN_EVIDENCE_REQUEST_BUDGET');
}

/**
 * 每轮留给第三方(Etherscan)请求的独立预算(T7b 第②段,D-523 第 6 条)——**不与同源
 * `EVM_CHAIN_EVIDENCE_REQUEST_BUDGET` 共用**(PRD §2.2.1 独立性)。Etherscan 一次请求 = 一个地址 ×
 * 一个方向 × 一段块区间;撞条数上限对半切也各算一次。env `EVM_CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET`,
 * 默认 400,每次现读(T7d,见 `chainEvidenceRateConfig.ts`)。
 */
function evmChainEvidenceThirdPartyRequestBudget(): number {
  return chainEvidenceRate('EVM_CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET');
}

const TRANSFER_TOPIC = ethers.id('Transfer(address,address,uint256)');

/**
 * Arbitrum 的默认切法(D-494⑤:两种都实现、都保留,默认值由主网实测选定)。
 * `ARBITRUM_SLICE_STRATEGY` env 可覆盖(测试/临时对比用);默认 `ADDRESS_TOPIC_FILTER`——
 * 理由见 `实测记录.md`:典型租户地址数远小于让「全量扫 + 本地过滤」占优的规模,而
 * `FULL_CONTRACT_SCAN` 在热门代币(USDC)上单次调用即可拉回几千条日志,数据量对**每个**
 * 组安全个都不友好。Ethereum 块密度低(一天约 7,200 块),没有这个矛盾,固定用地址 topic 过滤。
 */
const DEFAULT_ARBITRUM_STRATEGY: EvmSliceStrategy = 'ADDRESS_TOPIC_FILTER';
export function sliceStrategyFor(network: DepositNetwork): EvmSliceStrategy {
  if (network !== 'ARBITRUM' && network !== 'ARBITRUM_SEPOLIA') return 'ADDRESS_TOPIC_FILTER';
  const override = process.env.ARBITRUM_SLICE_STRATEGY;
  return override === 'FULL_CONTRACT_SCAN' || override === 'ADDRESS_TOPIC_FILTER' ? override : DEFAULT_ARBITRUM_STRATEGY;
}

/**
 * 同源写进 `ReconObservation.raw` 的形状。**第三方(`chainEvidenceEtherscan.ts`)必须逐字段映射成
 * 这个形状**(T7b 第②段,D-523 第 3 条)——导出只为让它引用同一个类型,形状本身一字未改。
 */
export interface EvmTransferRaw {
  transactionHash: string;
  logIndex: number;
  from: string;
  to: string;
  /** 最小单位,字符串(避免 JSON 里出现 BigInt)。 */
  value: string;
  blockNumber: number;
  token: string;
}

/**
 * `getLogsSliced` 的结果:**判定用返回值,不用抛错**——`test/concurrencyHygiene.test.ts`
 * 钉着「业务错误类必须继承 DomainError,内部控制流不许裸继承 `Error`」,而这两种情形
 * (切到 1 块仍报错 / 预算用完)都只是本文件内部的控制流信号,从不越出这个模块、
 * 从不面向用户,用判别式联合类型表达比再造两个裸继承 `Error` 的类更贴合那条纪律。
 */
type SlicedLogsResult =
  | { kind: 'ok'; logs: ethers.Log[] }
  /** 切到 1 块仍报错——这个窗口「核不了」,原因带具体区间。 */
  | { kind: 'unresolvable'; reason: string }
  /** 请求预算在这段区间用完——不是这段区间的问题,是整体覆盖不够(与 T7a 同一条纪律)。 */
  | { kind: 'budgetExhausted' };

/** 导出只为主网只读探针(`scripts/probe-thirdparty-evidence.ts`)能跑同一份同源代码,行为不变。 */
export function tsFetcher(provider: ethers.JsonRpcProvider): BlockTimestampFetcher {
  return async (n) => {
    const b = (await provider.send('eth_getBlockByNumber', [ethers.toQuantity(n), false])) as { timestamp?: string } | null;
    return b && typeof b.timestamp === 'string' ? Number(BigInt(b.timestamp)) : null;
  };
}

/**
 * 单次 `getLogs`,带自适应切片(D-494④):默认 `DEFAULT_EVM_SLICE_BLOCKS` 一段;
 * 报错就对半重试**同一段起点**(不推进);切到 1 块仍报错 → 抛 `SliceUnresolvableError`。
 * 一段成功后段大小恢复默认——不许一次报错就把后面所有段都传染成小段。
 */
/** 导出只为主网只读探针能跑同一份同源代码(T7b 第②段),行为不变。 */
export async function getLogsSliced(
  provider: ethers.JsonRpcProvider,
  filter: { address: string | string[]; topics: (string | string[] | null)[] },
  fromBlock: number, toBlock: number, budget: { remaining: number },
): Promise<SlicedLogsResult> {
  const out: ethers.Log[] = [];
  let cursor = fromBlock;
  let size = DEFAULT_EVM_SLICE_BLOCKS;
  while (cursor <= toBlock) {
    if (budget.remaining <= 0) return { kind: 'budgetExhausted' };
    const end = Math.min(toBlock, cursor + size - 1);
    budget.remaining--;
    try {
      const logs = await provider.getLogs({ ...filter, fromBlock: cursor, toBlock: end });
      out.push(...logs);
      cursor = end + 1;
      size = DEFAULT_EVM_SLICE_BLOCKS;
    } catch (e) {
      const step = nextEvmSliceStep(size);
      if (step.action === 'unresolvable') {
        return { kind: 'unresolvable', reason: `区块区间 ${cursor}-${end} 核不了(${step.reason})` };
      }
      size = step.nextSize; // 不推进 cursor —— 下一轮用更小的段重试同一起点
    }
  }
  return { kind: 'ok', logs: out };
}

/** 从一条 Transfer 日志的 32 字节 topic 取回 checksummed 地址。 */
function addressFromTopic(topic: string | undefined | null): string {
  return ethers.getAddress('0x' + (topic ?? '').slice(-40));
}

/**
 * 一条 Transfer 日志 → 同源写进 `raw` 的形状(T7b 第②段从下面的循环里原样抽出,表达式逐字未改)。
 * 抽出的唯一理由:主网只读探针要拿**同一份**同源映射去和第三方比 contentHash,不能在探针里抄一份。
 */
export function evmTransferRawOf(log: ethers.Log, tokenSymbol: string): EvmTransferRaw {
  const from = addressFromTopic(log.topics[1]);
  const to = addressFromTopic(log.topics[2]);
  const value = log.data && log.data !== '0x' ? BigInt(log.data).toString() : '0';
  return { transactionHash: log.transactionHash, logIndex: log.index, from, to, value, blockNumber: log.blockNumber, token: tokenSymbol };
}

export async function runEvmChainEvidenceForTenantNetwork(
  tenant: Tenant, network: DepositNetwork, windowDate: string,
  opts: {
    trigger?: ReconRunTrigger; now?: Date; requestBudget?: number;
    /** 第三方(Etherscan)这一轮的独立预算,测试用;生产不传,取 env `EVM_CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET`。 */
    thirdPartyRequestBudget?: number;
    /** 一轮容量,**只给测试注入**(T7c);生产不传,由两份预算常量推出。不跟 `requestBudget` 走,理由同 TRON(`chainEvidence.ts`)。 */
    scanCapacity?: number;
  } = {},
): Promise<ChainEvidenceRunResult> {
  const dimension = dimensionOf(network);
  const sourceKey = sourceKeyOf(network);
  const startedAt = opts.now ?? new Date();
  const cfg = networkConfig(network);
  const tzOffsetMin = await reportTzOf(tenant.id);
  const { start, end } = dayWindowBounds(windowDate, tzOffsetMin);
  // 本轮实际取到的事实键(两路都记;T8c 复核轮只认这些,见 `ChainEvidenceRunResult.seenFactKeys`)。
  const seen = new Set<string>();
  // 本轮选址(T7c):算出计划之后才有;选址模式下「核不了」原因后面带上计划规模。
  let planSummary: ChainEvidenceScanPlanSummary | undefined;

  // `sourceKind` 默认同源:下面所有同源分支的调用一字未改;只有第三方分支显式传 `THIRD_PARTY`(T7b 第②段)。
  const finish = async (
    verdict: { resolvable: true } | { resolvable: false; reason: string },
    expected: number, scanned: number, written: number,
    sourceKind: 'SAME_SOURCE' | 'THIRD_PARTY' = 'SAME_SOURCE',
  ): Promise<ChainEvidenceRunResult> => {
    const reason = verdict.resolvable ? null : verdict.reason + (planSummary ? scanPlanReasonSuffix(planSummary) : '');
    await recordRun({
      tenantId: tenant.id, dimension, windowDate, trigger: opts.trigger ?? 'SCHEDULED', sourceKind,
      consistentCount: 0, mismatchCount: 0,
      unresolvableCount: verdict.resolvable ? 0 : Math.max(1, expected),
      pendingCount: 0,
      expectedCount: expected, scannedCount: scanned,
      unresolvableReason: reason,
      // 取数范围(T9b):算出计划之后的每一轮都写(全扫也写);早退分支还没有计划,留空 = 页面「未记录」。
      scanPlan: planSummary ?? null,
      startedAt, finishedAt: new Date(),
    });
    const seenFactKeys = [...seen];
    const plan = planSummary ? { scanPlan: planSummary } : {};
    return reason === null
      ? { status: 'complete', expected, scanned, written, seenFactKeys, ...plan }
      : { status: 'unresolvable', reason, expected, scanned, written, seenFactKeys, ...plan };
  };

  const rpcUrl = tenantRpcUrl(tenant, network) || cfg.rpcUrl;
  if (!rpcUrl) {
    await recordSourceAttempt({ tenantId: tenant.id, sourceKey, outcome: 'no_rpc', now: startedAt, detail: '这条链没有可用的节点地址' });
    return finish({ resolvable: false, reason: '节点未追上' }, 0, 0, 0);
  }

  const addrRows = await prisma.depositAddress.findMany({
    where: { tenantId: tenant.id, family: cfg.family },
    select: { address: true, derivationIndex: true, createdAt: true },
  });
  const continuity = derivationIndexContinuity(addrRows.map((r) => r.derivationIndex));
  if (!continuity.continuous) {
    return finish({ resolvable: false, reason: `地址集不完整(${continuity.gap})` }, 0, 0, 0);
  }

  // 选址(T7c,D-555):与 TRON 同一个纯层、同一个共用 IO 件;同源与第三方用同一个计划。
  const treasury = treasuryAddressSet(tenant).evm;
  const familyNetworks = ALL_NETWORKS.filter((n) => familyOf(n) === cfg.family);
  // 本轮容量与它的来源数值(T9b):与改前同一个换算(`evidenceScanCapacity`,两份预算取较小者),另把来源数值一并落进 `scanPlan`。
  const capacity = evidenceScanCapacityDetail('EVM', {
    sameSourceBudget: evmChainEvidenceRequestBudget(), thirdPartyBudget: evmChainEvidenceThirdPartyRequestBudget(),
    thirdPartyGapMs: chainEvidenceRate('ETHERSCAN_MIN_GAP_MS'), tokenCount: cfg.tokens.length, injectedCapacity: opts.scanCapacity,
  });
  const plan = await resolveEvidenceScanPlan({
    tenantId: tenant.id, network, familyNetworks, addresses: addrRows, treasury, windowStart: start, windowEnd: end,
    capacity: capacity.capacity,
  });
  planSummary = scanPlanSummaryOf(plan, capacity);
  const toScan = plan.toScan;
  const expected = plan.planned;

  if (expected === 0) return finish({ resolvable: true }, 0, 0, 0);

  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const budget = { remaining: opts.requestBudget ?? evmChainEvidenceRequestBudget() };
  const tsOf = tsFetcher(provider);

  let headBlock: number;
  let headTs: number | null;
  try {
    headBlock = await provider.getBlockNumber();
    headTs = await tsOf(headBlock);
  } catch (e) {
    await recordSourceAttempt({ tenantId: tenant.id, sourceKey, now: startedAt, outcome: 'error', detail: `取链头失败:${e instanceof Error ? e.message.slice(0, 120) : String(e)}` });
    return finish({ resolvable: false, reason: '节点未追上' }, expected, 0, 0);
  }
  if (headTs === null) {
    await recordSourceAttempt({ tenantId: tenant.id, sourceKey, now: startedAt, outcome: 'error', detail: '取不到链头块的时间戳' });
    return finish({ resolvable: false, reason: '节点未追上' }, expected, 0, 0);
  }

  const startSec = Math.floor(start.getTime() / 1000);
  const endSec = Math.floor(end.getTime() / 1000);
  const windowStartBlock = await firstBlockAtOrAfter(tsOf, 0, headBlock, startSec);
  const windowEndBlockRaw = windowStartBlock === null
    ? null
    : await firstBlockAtOrAfter(tsOf, Math.min(windowStartBlock, headBlock), headBlock, endSec);
  if (windowStartBlock === null || windowEndBlockRaw === null) {
    await recordSourceAttempt({ tenantId: tenant.id, sourceKey, now: startedAt, outcome: 'error', detail: '取不到区块时间,算不出窗口对应的块' });
    return finish({ resolvable: false, reason: '取不到区块时间,算不出窗口对应的块' }, expected, 0, 0);
  }
  const windowEndBlock = Math.min(headBlock, windowEndBlockRaw - 1);
  const scanFrom = Math.min(windowStartBlock, headBlock);
  const scanTo = windowEndBlock;

  // ── 选源(T7b 第②段,D-523 第 2 条):能解析出 Etherscan key 且这条链第三方已实现 → 先试第三方;
  //    否则直接走下面的同源(一字未改)。第三方**真失败**(HTTP 错 / 限频 / 过滤没生效 / 单块仍撞上限)
  //    → 落到下面的同源重取一遍(全新同源预算),`sourceKind` 如实写同源;取全了或纯预算用尽不回落
  //    (与第①段 TRON 同一条规则:预算用尽 → 本轮如实判「核不了(覆盖 N%)」)。**不续扫**:取数不跨轮
  //    累计进度,没扫到的地址不会在下一个小时接着扫(该窗口已有 `ReconRun`,调度幂等跳过);这个窗口
  //    下一次取数是 T+1 / T+7 复核(从头重取,T8c),再之后只能等手动回补(T9)。
  //    块区间 / 链头 / 确认数沿用上面同源节点算出的同一组值——两源必须扫逐块相同的区间,
  //    边界块才不会一边有一边没有(字段对照表第②段 §7)。
  const thirdPartyKey = thirdPartyReady(network) ? tenantEtherscanApiKey(tenant) : null;
  if (thirdPartyKey) {
    const tpSourceKey = thirdPartySourceKeyOf(network);
    const tpBudget = { remaining: opts.thirdPartyRequestBudget ?? evmChainEvidenceThirdPartyRequestBudget() };
    let tpScanned = 0;
    let tpWritten = 0;
    let tpFailure: string | null = null;
    let tpBudgetExhausted = false;
    if (scanTo >= scanFrom) {
      for (const addr of toScan) {
        if (tpBudget.remaining <= 0) { tpBudgetExhausted = true; break; }
        const r = await fetchEtherscanTransfersForAddress(network, thirdPartyKey.key, addr, cfg.tokens, scanFrom, scanTo, tpBudget);
        for (const t of r.transfers) {
          const factKey = `${t.transactionHash}:${t.logIndex}`;
          seen.add(factKey);
          const rec = await recordObservation({ tenantId: tenant.id, dimension, windowDate, sourceKind: 'THIRD_PARTY', factKey, raw: t as unknown });
          if (rec.wasNew) tpWritten++;
        }
        // 只有收付两向都翻到底的地址才算"扫到了"——预算在中途用尽的那个地址不算(覆盖率如实少一个)。
        if (r.status === 'ok') { tpScanned++; continue; }
        if (r.status === 'budgetExhausted') { tpBudgetExhausted = true; break; }
        tpFailure = r.detail; // 已脱敏
        break; // 真失败:本轮要回落同源,继续打第三方只是白花预算
      }
    }
    // 一轮只记一次来源健康(不按地址逐个记):逐个记时后一个地址的 ok 会把前一个的失败覆盖掉,
    // 页面就看不到"最近一轮第三方失败了"。区间为空(节点没追上窗口终点)时一次都没打,不记。
    if (scanTo >= scanFrom) {
      await recordSourceAttempt({
        tenantId: tenant.id, sourceKey: tpSourceKey, now: startedAt,
        outcome: tpFailure || tpBudgetExhausted ? 'partial' : 'ok',
        detail: tpFailure ? `地址 ${tpFailure} 未翻完` : tpBudgetExhausted ? '预算用尽' : null,
      });
    }
    if (!tpFailure) {
      const tpVerdict = windowVerdictEvm({
        addressSetContinuous: true, addressSetGapDetail: null,
        headAt: new Date(headTs * 1000), windowEnd: end,
        incompleteAddress: null,
        expectedAddressCount: expected, scannedAddressCount: tpScanned,
        headBlock, windowEndBlock, requiredConfirmations: cfg.confirmations,
      });
      return finish(tpVerdict, expected, tpScanned, tpWritten, 'THIRD_PARTY');
    }
    // 真失败 → 落到下面的同源。已写下的第三方观测不撤销(append-only 的真实证据),只是这一轮的结论改记同源。
  }

  const strategy = sliceStrategyFor(network);
  const groups = groupEvmAddresses(toScan);
  const toScanLower = new Set(toScan.map((a) => a.toLowerCase()));
  const contracts = cfg.tokens.map((t) => t.contract);
  const tokenOf = (addr: string) => cfg.tokens.find((t) => t.contract.toLowerCase() === addr.toLowerCase());

  const logs: ethers.Log[] = [];
  let sliceFailureReason: string | null = null;
  let budgetExhausted = false;
  let scannedAll = false;
  const scannedAddrs = new Set<string>();

  if (scanTo >= scanFrom) {
    if (strategy === 'FULL_CONTRACT_SCAN') {
      // 调用次数与地址数无关:只按合约拉整段的全部 Transfer,收付两向都在这一次里
      // (topic1/topic2 都不过滤),本地按地址集过滤。
      const got = await getLogsSliced(provider, { address: contracts, topics: [TRANSFER_TOPIC] }, scanFrom, scanTo, budget);
      if (got.kind === 'ok') { logs.push(...got.logs); scannedAll = true; } // 全量扫过一遍,toScan 里每个地址(哪怕零转账)都被覆盖了
      else if (got.kind === 'unresolvable') sliceFailureReason = got.reason;
      else budgetExhausted = true;
    } else {
      groupLoop: for (const group of groups) {
        const topics = group.map((a) => ethers.zeroPadValue(ethers.getAddress(a), 32).toLowerCase());
        const toRes = await getLogsSliced(provider, { address: contracts, topics: [TRANSFER_TOPIC, null, topics] }, scanFrom, scanTo, budget);
        if (toRes.kind === 'unresolvable') { sliceFailureReason = toRes.reason; break groupLoop; }
        if (toRes.kind === 'budgetExhausted') { budgetExhausted = true; break groupLoop; }
        logs.push(...toRes.logs);

        const fromRes = await getLogsSliced(provider, { address: contracts, topics: [TRANSFER_TOPIC, topics, null] }, scanFrom, scanTo, budget);
        if (fromRes.kind === 'unresolvable') { sliceFailureReason = fromRes.reason; break groupLoop; }
        if (fromRes.kind === 'budgetExhausted') { budgetExhausted = true; break groupLoop; }
        logs.push(...fromRes.logs);

        for (const a of group) scannedAddrs.add(a.toLowerCase());
      }
      scannedAll = scannedAddrs.size >= toScan.length;
    }
  } else {
    // 窗口终点对应的块还没有落在 [scanFrom, headBlock] 里(节点没追上)——不用扫,
    // 下面的 windowVerdictEvm 会因为确认数/headAt 不够而正确报「核不了」。
    scannedAll = false;
  }

  // 「全扫过」= 本轮真去扫的地址都扫到了,计 `toScan.length`,不是应扫数(T7c):选址模式下被截掉的地址
  // 在应扫里、不在 `toScan` 里,写成 `expected` 会把截断的窗口误判「取全」。全扫模式两者相等,行为不变。
  const scanned = scannedAll ? toScan.length : scannedAddrs.size;
  let written = 0;
  for (const log of logs) {
    const token = tokenOf(log.address);
    if (!token) continue; // getLogs 只会返回我们点名的合约,取不到说明列表与结果不同源
    const from = addressFromTopic(log.topics[1]);
    const to = addressFromTopic(log.topics[2]);
    if (strategy === 'FULL_CONTRACT_SCAN' && !toScanLower.has(from.toLowerCase()) && !toScanLower.has(to.toLowerCase())) continue;
    const raw = evmTransferRawOf(log, token.symbol);
    const factKey = `${log.transactionHash}:${log.index}`;
    seen.add(factKey);
    const rec = await recordObservation({ tenantId: tenant.id, dimension, windowDate, sourceKind: 'SAME_SOURCE', factKey, raw: raw as unknown });
    if (rec.wasNew) written++;
  }

  await recordSourceAttempt({
    tenantId: tenant.id, sourceKey, now: startedAt,
    outcome: sliceFailureReason ? 'partial' : budgetExhausted ? 'partial' : 'ok',
    detail: sliceFailureReason ?? (budgetExhausted ? '预算用尽' : null),
  });

  if (sliceFailureReason) {
    return finish({ resolvable: false, reason: sliceFailureReason }, expected, scanned, written);
  }

  const verdict = windowVerdictEvm({
    addressSetContinuous: true, addressSetGapDetail: null,
    headAt: new Date(headTs * 1000), windowEnd: end,
    incompleteAddress: null,
    expectedAddressCount: expected, scannedAddressCount: scanned,
    headBlock, windowEndBlock, requiredConfirmations: cfg.confirmations,
  });
  return finish(verdict, expected, scanned, written);
}
