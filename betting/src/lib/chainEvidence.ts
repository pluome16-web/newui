import 'server-only';
import type { DepositNetwork, Tenant, ReconRunTrigger } from '@prisma/client';
import { prisma } from './prisma';
import { networkConfig, isNetworkAllowed, ALL_NETWORKS, familyOf, type TokenConfig } from './networks';
import { tenantRpcUrl, tenantTronApiKey, tenantTronScanApiKey, treasuryAddressSet, liveNetworks } from './custody';
import { tronThrottle } from './tronRate';
import { reportTzOf } from './reportTz';
import { recordObservation, recordRun, recordSourceAttempt, latestRun } from './reconEvidence';
import { tenantDayStr } from './reconEvidenceSpec';
import { failureNoter, failureSummary, type SweepFailures } from './sweepFailures';
import { evidenceReady, thirdPartyReady, CHANNEL_CAPABILITIES } from './reconChannelCapability';
import {
  dimensionOf, sourceKeyOf, thirdPartySourceKeyOf, dayWindowBounds, windowVerdict, derivationIndexContinuity,
  FULLY_SYNCED_BUFFER_MS, evidenceScanCapacityDetail, scanPlanReasonSuffix,
} from './chainEvidenceSpec';
import { fetchTronScanTransfersForAddress } from './chainEvidenceTronScan';
// `creditedDepositAddresses` / `ChainEvidenceRunResult` 住在中立文件 `chainEvidenceShared.ts`
// (2026-09-27 T7e)——本文件与 `chainEvidenceEvm.ts` 都要用,而本文件的 `runChainEvidenceSweep`
// 又要调用 `chainEvidenceEvm.ts` 分发 EVM 家族,两个大文件互相 import 会成环,所以共用部分
// 抽到不反向依赖它们的第三个文件。
import { resolveEvidenceScanPlan, scanPlanSummaryOf, type ChainEvidenceRunResult, type ChainEvidenceScanPlanSummary } from './chainEvidenceShared';
import { runEvmChainEvidenceForTenantNetwork } from './chainEvidenceEvm';
import { chainEvidenceRate, chainEvidenceRateConfig, rateConfigAlert } from './chainEvidenceRateConfig';
import { reportCondition } from './opsAlert';
import type { OpsAlert } from './opsAlertSpec';

export type { ChainEvidenceRunResult };

/**
 * **链上独立取数 · TRON 同源(IO 层)**(战役「对账优化」T7a)。`server-only`。
 *
 * ── 独立性边界(PRD §2.2.1,承重)────────────────────────────────────────────
 * 本文件**刻意不 import** `src/integrations/chainWatcher.ts`,也**刻意不读**:
 * · `ChainCursor`(扫链游标) · `SystemState` 里的 `tron-sweep:*`(扫链分趟进度)
 * · `DepositAddress.watchUntil`(扫链用来筛"热地址"的字段)
 * 只 import `custody.ts` / `networks.ts` 这类**读配置**的函数(节点地址、key、国库地址、
 * 租户启用了哪些链),不 import 扫链本身的扫描/入账逻辑。`test/reconExceptionImportGuard.test.ts`
 * 的扫描面已扩到本文件与 `reconChannelCapability.ts`,把 `chainWatcher.ts` 列进禁止名单。
 *
 * ── 与 D-486 ④「每日必扫集」的一处偏离(D-489 指挥官核实后维持):当前热地址 ─────────
 * D-486 代定的必扫集是「入过账的地址 ∪ 当前热地址 ∪ 全部出款/国库地址」,而「当前热地址」
 * 在本仓库里唯一的定义就是 `watchUntil > now` —— 与上一段的独立性红线字面冲突(§2.2.1
 * 原文点名禁止读 `watchUntil`)。**PRD 第 106 行(独立性红线)与第 295 行(D-486④ 代定口径)
 * 本身互相矛盾**,按第 106 行执行(D-489):把「当前热地址」从必扫集里拿掉,PRD 勘误由
 * 指挥官后续统一补。「全部出款/国库地址」—— `treasuryAddressSet`,PRD 原文无歧义,照做。
 *
 * ── 「入过账的地址」怎么取(D-489 改法,替换本文件此前一版的自观测循环实现)───────────
 * 本文件此前把「入过账的地址」改成"取数层自己过去 7 天观测到的地址"——这是循环论证:
 * 取数层只观测它自己扫过的地址,一个刚入过账、还没被 7 天轮转集排到的地址永远进不了
 * 必扫集,最长要等 7 天才被"优先"扫到,而这正是"必扫集"本来要解决的问题。
 * **改法**:第 106 行禁止的四样是 `chainWatcher.ts` / `ChainCursor`(扫链游标) /
 * `tron-sweep:*`(扫链分趟进度) / `watchUntil`(扫链热地址字段)——**没有禁止读
 * `DepositOrder`**。「入过账」本来就该从订单表直接取:查该租户、**本链族**(同一
 * derivation 下的全部网络,如 TRON 主网与 NILE 测试网共用一份地址,用 `familyOf` 展开)
 * 状态为 `CREDITED` 的订单,按 `address` 去重(直接 prisma 查 `DepositOrder` 表本身,
 * **不 import** `src/lib/deposits.ts` 的任何业务逻辑函数)。
 * **这一项只增加必扫范围,不减少覆盖**——轮转集照旧覆盖其余全部地址;新写法只是让"已经
 * 真实入过账的地址"不必再等轮转排到才被优先扫,不影响"7 天内全部地址至少被扫一次"这条
 * 覆盖率底线。
 * **T7c 起这是「装得下」时的做法**:地址多到一轮容量装不下时,入过账的也改按 7 天轮转、只有金库
 * 与当天有动账的天天扫(见 `chainEvidenceSpec.evidenceScanPlan` 段头与 `docs/flows-recon.md`
 * 「超预算时的选址」)。
 *
 * ── D04(判余额不符的地址纳入必扫集)不做 ─────────────────────────────────────
 * 那要等 T8 勾对出「哪些地址余额不符」才有输入,本卡没有这个信号源,按任务卡第 2 节留位。
 *
 * ── 不用游标(D-486 ②)──────────────────────────────────────────────────────
 * 每个窗口从窗口起点枚举到终点,不跨轮累计进度;一轮没扫完就整轮判「核不了」,
 * 下一次同一窗口的重跑交给 T8c 的 T+1 / T+7 复核(从头重取)与 T9 的手动回补
 * (`幂等：该租户 × 维度 × 窗口已有 ReconRun 就不重跑` 只管本文件的定时取数)。
 */

// 一轮里留给"翻页请求"的预算(独立登记,不与 `TRON_ROUND_BUDGET_MS` 共享——那是扫链自己的时间预算)。
// 用完即停,没扫到的地址计入覆盖率缺口。T7d(D-557)起每次现读 env `CHAIN_EVIDENCE_REQUEST_BUDGET`
// (默认 400,填错回落默认 + 告警,不再可能是 NaN),读取与校验只在 `chainEvidenceRateConfig.ts`。
export function chainEvidenceRequestBudget(): number {
  return chainEvidenceRate('CHAIN_EVIDENCE_REQUEST_BUDGET');
}

// TronGrid 每地址每代币每轮最多翻几页(与 chainWatcher 的 TRON_MAX_PAGES 同一个数字,
// 但各自独立登记——这里不 import 那边的常量,避免建立耦合)。
const TRON_MAX_PAGES = 100;

// 与主网只读探针(`scripts/probe-thirdparty-evidence.ts`)共用——那边要拿同源的原始 fetch
// 结果去跟第三方映射结果比对 contentHash,不经过 `recordObservation`(探针绝不写库)。
export interface TronTransferRow {
  transaction_id: string;
  value: string;
  from?: string;
  to?: string;
  block_timestamp: number;
  event_index?: number;
}

export interface FetchAddressResult {
  transfers: TronTransferRow[];
  drained: boolean;
  incompleteDetail: string | null;
}

/** 单个地址 × 单个代币,把窗口内的转账翻到底(**不带 `only_to`**,收付两向都要;D-486 ⑤)。 */
export async function fetchTronTransfersForAddress(
  rpcBase: string, apiKey: string | null, address: string, token: TokenConfig,
  windowStartMs: number, windowEndMs: number, budget: { remaining: number },
): Promise<FetchAddressResult> {
  const headers: Record<string, string> = {};
  if (apiKey) headers['TRON-PRO-API-KEY'] = apiKey;
  let fingerprint: string | null = null;
  const transfers: TronTransferRow[] = [];
  for (let page = 0; page < TRON_MAX_PAGES; page++) {
    if (budget.remaining <= 0) return { transfers, drained: false, incompleteDetail: `${address}(预算用尽)` };
    budget.remaining--;
    await tronThrottle();
    const fp = fingerprint ? `&fingerprint=${encodeURIComponent(fingerprint)}` : '';
    const url = `${rpcBase}/v1/accounts/${address}/transactions/trc20?only_confirmed=true`
      + `&contract_address=${token.contract}&min_timestamp=${windowStartMs}&max_timestamp=${windowEndMs}&limit=200${fp}`;
    let res: Response;
    try {
      res = await fetch(url, { headers });
    } catch (e) {
      return { transfers, drained: false, incompleteDetail: `${address}(请求失败:${e instanceof Error ? e.message.slice(0, 80) : String(e)})` };
    }
    if (!res.ok) return { transfers, drained: false, incompleteDetail: `${address}(HTTP ${res.status})` };
    const json = await res.json() as { data?: TronTransferRow[]; meta?: { fingerprint?: string } };
    const rows = json.data ?? [];
    transfers.push(...rows);
    fingerprint = json.meta?.fingerprint ?? null;
    if (!fingerprint || rows.length < 200) return { transfers, drained: true, incompleteDetail: null };
  }
  return { transfers, drained: false, incompleteDetail: `${address}(超过分页上限 ${TRON_MAX_PAGES})` };
}

/** 链头时间(`/wallet/getnowblock` 的块时间,毫秒)。取不到时返回 `null`(调用方按"节点未追上"处理)。 */
export async function fetchTronHeadAt(rpcBase: string, apiKey: string | null): Promise<Date | null> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers['TRON-PRO-API-KEY'] = apiKey;
  try {
    await tronThrottle();
    const res = await fetch(`${rpcBase}/wallet/getnowblock`, { method: 'POST', headers, body: '{}' });
    if (!res.ok) return null;
    const json = await res.json() as { block_header?: { raw_data?: { timestamp?: number } } };
    const ts = json.block_header?.raw_data?.timestamp;
    return typeof ts === 'number' && ts > 0 ? new Date(ts) : null;
  } catch {
    return null;
  }
}

/**
 * 对一个 (租户, 网络, 窗口) 跑一轮 TRON 同源取数。**不做幂等短路**——每次调用都是独立的一轮,
 * `recordRun` 按 `ReconRun` 自己的"只追加"语义写一行;幂等由调用方(`runChainEvidenceSweep`)
 * 在跑之前查 `latestRun` 决定要不要跑。这样测试可以直接调本函数验证"补跑会新写一行",
 * 也符合任务卡"取数层不做判断"的口径——它只负责跑一轮、记一轮。
 */
/** 每轮留给第三方(TronScan)请求的独立预算——**不与同源 `CHAIN_EVIDENCE_REQUEST_BUDGET` 共用**
 *(PRD §2.2.1 独立性:第三方不共用扫链/同源的节流闸与预算)。env `CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET`,
 * 默认 400,每次现读(T7d,见 `chainEvidenceRateConfig.ts`)。 */
function chainEvidenceThirdPartyRequestBudget(): number {
  return chainEvidenceRate('CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET');
}

/** `factKey` 生成——两个数据源共用同一条逻辑(D-486③ 的复合键分支),保证同一笔转账无论谁写都落到同一个事实键上。 */
export function tronFactKey(t: { transaction_id: string; event_index?: number; from?: string; to?: string; value: string }, symbol: string): string {
  return t.event_index != null
    ? `${t.transaction_id}:${t.event_index}`
    : `${t.transaction_id}:${symbol}:${t.from ?? ''}:${t.to ?? ''}:${t.value}`;
}

export async function runChainEvidenceForTenantNetwork(
  tenant: Tenant, network: DepositNetwork, windowDate: string,
  opts: {
    trigger?: ReconRunTrigger; now?: Date; requestBudget?: number;
    /** 第三方(TronScan)这一轮的独立预算,测试用;生产不传,取 env `CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET`。 */
    thirdPartyRequestBudget?: number;
    /**
     * 一轮容量(最多扫几个地址),**只给测试注入**(T7c);生产不传,由两份预算**常量**推出
     * (`evidenceScanCapacity`)。刻意不跟 `requestBudget` 走:测试把某一轮预算调小是为了测「预算用尽 →
     * 覆盖 N%」,若容量跟着缩,那些场景会被切成选址、测不出来。
     */
    scanCapacity?: number;
  } = {},
): Promise<ChainEvidenceRunResult> {
  const dimension = dimensionOf(network);
  const sourceKey = sourceKeyOf(network);
  const thirdPartySourceKey = thirdPartySourceKeyOf(network);
  const startedAt = opts.now ?? new Date();
  const cfg = networkConfig(network);
  const tzOffsetMin = await reportTzOf(tenant.id);
  const { start, end } = dayWindowBounds(windowDate, tzOffsetMin);
  // 本轮实际取到的事实键(两路都记;T8c 复核轮只认这些,见 `ChainEvidenceRunResult.seenFactKeys`)。
  const seen = new Set<string>();
  // 本轮选址(T7c):算出计划之后才有;选址模式下「核不了」原因后面带上计划规模,运营看得到今天只扫了哪一部分。
  let planSummary: ChainEvidenceScanPlanSummary | undefined;

  const finish = async (
    sourceKind: 'SAME_SOURCE' | 'THIRD_PARTY',
    verdict: { resolvable: true } | { resolvable: false; reason: string },
    expected: number, scanned: number, written: number,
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
  // 走到"取全了/核不了"判定之前的早退分支(节点没配 / 地址集不完整)——这些与"选哪个数据源"
  // 无关,发生在选源判断之前,一律记同源(现状不变:这几种情况第三方也扫不出更好的结果)。
  const finishSame = (verdict: { resolvable: true } | { resolvable: false; reason: string }, expected: number, scanned: number, written: number) =>
    finish('SAME_SOURCE', verdict, expected, scanned, written);

  const rpcUrl = tenantRpcUrl(tenant, network) || cfg.rpcUrl;
  const apiKey = tenantTronApiKey(tenant) || process.env.TRONGRID_API_KEY || null;
  if (!rpcUrl) {
    await recordSourceAttempt({ tenantId: tenant.id, sourceKey, outcome: 'no_rpc', now: startedAt, detail: '这条链没有可用的节点地址' });
    return finishSame({ resolvable: false, reason: '节点未追上' }, 0, 0, 0);
  }

  const addrRows = await prisma.depositAddress.findMany({
    where: { tenantId: tenant.id, family: cfg.family },
    select: { address: true, derivationIndex: true, createdAt: true },
  });
  const continuity = derivationIndexContinuity(addrRows.map((r) => r.derivationIndex));
  if (!continuity.continuous) {
    // **地址集是否完整是结构性问题,与"今天轮到扫谁"无关**——不能等凑出 `expected > 0`
    // 才检查,否则一个有缺口但恰好今天没有任何地址轮到扫的窗口会被误判"取全了"
    // (0/0 天然可解),把地址集的漏洞悄悄放过去。所以在算 `toScan` 之前先短路。
    return finishSame({ resolvable: false, reason: `地址集不完整(${continuity.gap})` }, 0, 0, 0);
  }

  // 选址(T7c,D-555):装得下 → 与改前逐字相同的全集;装不下 → 金库 > 当天动账 > 入过账轮转 > 从没入过账轮转,
  // 应扫 = 计划大小。同源与第三方用同一个计划(回落同源也按它重扫)。见 `chainEvidenceSpec.evidenceScanPlan`。
  const treasury = treasuryAddressSet(tenant).tron;
  const familyNetworks = ALL_NETWORKS.filter((n) => familyOf(n) === cfg.family);
  // 本轮容量与它的来源数值(T9b):与改前同一个换算(`evidenceScanCapacity`,两份预算取较小者),另把来源数值一并落进 `scanPlan`。
  const capacity = evidenceScanCapacityDetail('TRON', {
    sameSourceBudget: chainEvidenceRequestBudget(), thirdPartyBudget: chainEvidenceThirdPartyRequestBudget(),
    thirdPartyGapMs: chainEvidenceRate('TRONSCAN_MIN_GAP_MS'), tokenCount: cfg.tokens.length, injectedCapacity: opts.scanCapacity,
  });
  const plan = await resolveEvidenceScanPlan({
    tenantId: tenant.id, network, familyNetworks, addresses: addrRows, treasury, windowStart: start, windowEnd: end,
    capacity: capacity.capacity,
  });
  planSummary = scanPlanSummaryOf(plan, capacity);
  const toScan = plan.toScan;
  const expected = plan.planned;

  if (expected === 0) {
    // 这个链族一个要扫的地址都没有(新租户/没启用):天然「取全了」,写一行 0/0 的结论,
    // 与「本轮跳过」区分开(那是任务结果层面的事,不影响本函数的"跑了一轮"语义)。
    return finishSame({ resolvable: true }, 0, 0, 0);
  }

  const headAt = await fetchTronHeadAt(rpcUrl, apiKey);

  /**
   * 同源扫描一轮(D-486 ⑤;闭包是为了让"用第三方失败后回落"能重新跑一遍**全新预算**的同源扫描,
   * 而不是接着一个可能已经跑到一半的第三方预算)。
   *
   * T8e(D-546 (b))修两处 T7a 遗留缺陷,口径照下方第三方一支(T8c 已修,D-535 (b)):
   * ① **只有每个代币都翻到底的地址才计入「已扫」**。原写法只要这个地址发出过一次请求就 `scanned++`,
   *    预算在它中途用尽时也算已扫;若它恰好是最后一个地址,`scanned === expected`,整窗口被**误判取全**
   *    (本该「核不了(覆盖 N%)」)。现在预算一用尽(发请求前已尽,或翻页翻到一半用尽)就停下本轮,
   *    这个地址不计数 —— 后面的地址本来也没有预算了,交给覆盖率兜底。
   * ② **来源健康一轮只记一个结论**。原写法逐地址 `recordSourceAttempt`(覆盖写「此刻」那一行),最后一个
   *    地址的 ok 会盖掉前面地址的失败,当天尝试数也按地址数重复累加。现在循环结束后记一次:有失败 →
   *    partial 并点名第一个失败的地址;否则预算用尽 → partial「预算用尽」;否则 ok。
   * 真失败(HTTP 错 / 撞分页上限)仍按原行为继续扫后面的地址与代币,该地址不计已扫;窗口结论照旧由
   * `incompleteAddress`(第一个真失败的明细)判「翻页未完」。
   */
  const runSameSource = async (budget: { remaining: number }) => {
    let scanned = 0;
    let written = 0;
    let incompleteAddress: string | null = null;
    let failedAddress: string | null = null;
    let budgetExhausted = false;
    addrLoop: for (const addr of toScan) {
      let addrOk = true;
      for (const token of cfg.tokens) {
        if (budget.remaining <= 0) { budgetExhausted = true; break addrLoop; } // 没发请求:这个地址不算已扫
        const r = await fetchTronTransfersForAddress(rpcUrl, apiKey, addr, token, start.getTime(), end.getTime() - 1, budget);
        for (const t of r.transfers) {
          const factKey = tronFactKey(t, token.symbol);
          seen.add(factKey);
          const rec = await recordObservation({ tenantId: tenant.id, dimension, windowDate, sourceKind: 'SAME_SOURCE', factKey, raw: t as unknown });
          if (rec.wasNew) written++;
        }
        if (r.drained) continue;
        if (r.incompleteDetail && r.incompleteDetail.includes('预算用尽')) { budgetExhausted = true; break addrLoop; } // 翻到一半用尽:不算已扫
        addrOk = false;
        incompleteAddress = incompleteAddress ?? r.incompleteDetail ?? `${addr}(未翻完)`;
        failedAddress = failedAddress ?? addr;
      }
      if (addrOk) scanned++;
    }
    await recordSourceAttempt({
      tenantId: tenant.id, sourceKey, now: startedAt,
      outcome: failedAddress || budgetExhausted ? 'partial' : 'ok',
      detail: failedAddress ? `地址 ${failedAddress} 未翻完` : budgetExhausted ? '预算用尽' : null,
    });
    return { scanned, written, incompleteAddress };
  };

  /**
   * 第三方(TronScan)扫描一轮(T7b,D-523 第 2 条 · D-494 ⑦ 清单外代币)。与同源结构对称,
   * 差别有两点:① 调用 `fetchTronScanTransfersForAddress` 时**不按代币逐个查**——一次拉
   * 这个地址全部代币的转账(同源做不到这件事,第三方补上,见 `chainEvidenceTronScan.ts`
   * 文件头);② 写观测时 `sourceKind: 'THIRD_PARTY'`,来源健康表记在 `thirdPartySourceKey`
   * 上——**不碰**同源的 `sourceKey` 那一行。
   */
  //
  // T8c(D-535 (b))修两处 T7b 第①段遗留缺陷,口径照 EVM 侧 `chainEvidenceEvm.ts` 第三方分支:
  // ① **只有翻到底的地址才计入「已扫」**。原写法每个地址无条件 `scanned++`,预算在某地址中途用尽时
  //    它也被计为已扫;若它恰好是最后一个地址,`scanned === expected`,这一轮会被**误判为取全**。
  //    现在中途用尽的地址不计数、并停止本轮(后面的地址本来也没预算了),窗口如实判「覆盖 N%」。
  // ② **来源健康一轮只记一个结论**。原写法逐地址 `recordSourceAttempt`(覆盖写「此刻」那一行),
  //    最后一个地址的 ok 会盖掉前面地址的失败,页面就看不到「最近一轮第三方失败了」;当天计数也被
  //    按地址数重复累加。现在循环结束后记一次:有失败 → 失败(点名第一个失败的地址);否则预算
  //    用尽 → 部分;否则 ok。
  // 真失败(HTTP 错 / 翻页未完 / 缺字段)仍按原行为继续扫后面的地址(不像 EVM 那样当场停)——
  // 那一步会改变第三方的请求次数,不在本次修复范围内;结论照旧回落同源,不受影响。
  const runThirdParty = async (key: string, budget: { remaining: number }) => {
    let scanned = 0;
    let written = 0;
    let incompleteAddress: string | null = null;
    let failedAddress: string | null = null;
    let budgetExhausted = false;
    for (const addr of toScan) {
      if (budget.remaining <= 0) { budgetExhausted = true; break; } // 预算已尽,这个地址没扫——不算"翻页未完",交给覆盖率兜底
      const r = await fetchTronScanTransfersForAddress(network, key, addr, cfg.tokens, start.getTime(), end.getTime() - 1, budget);
      for (const t of r.transfers) {
        const factKey = tronFactKey(t, t.token_info.symbol);
        seen.add(factKey);
        const rec = await recordObservation({ tenantId: tenant.id, dimension, windowDate, sourceKind: 'THIRD_PARTY', factKey, raw: t as unknown });
        if (rec.wasNew) written++;
      }
      if (r.drained) { scanned++; continue; }
      if (r.incompleteDetail && r.incompleteDetail.includes('预算用尽')) { budgetExhausted = true; break; } // 中途用尽:这个地址不算已扫
      incompleteAddress = incompleteAddress ?? r.incompleteDetail ?? `${addr}(未翻完)`;
      failedAddress = failedAddress ?? addr;
    }
    await recordSourceAttempt({
      tenantId: tenant.id, sourceKey: thirdPartySourceKey, now: startedAt,
      outcome: failedAddress || budgetExhausted ? 'partial' : 'ok',
      detail: failedAddress ? `地址 ${failedAddress} 未翻完` : budgetExhausted ? '预算用尽' : null,
    });
    return { scanned, written, incompleteAddress };
  };

  // ── 选源(D-523 第 2 条):能解析出 key 且这条链的第三方已实现 → 先试第三方;
  //    否则直接走同源(现状不变)。──────────────────────────────────────────────
  const thirdPartyKey = thirdPartyReady(network) ? tenantTronScanApiKey(tenant) : null;
  if (thirdPartyKey) {
    const tpBudget = { remaining: opts.thirdPartyRequestBudget ?? chainEvidenceThirdPartyRequestBudget() };
    const tp = await runThirdParty(thirdPartyKey.key, tpBudget);
    const tpVerdict = windowVerdict({
      addressSetContinuous: true, addressSetGapDetail: null,
      headAt: headAt ?? new Date(0), windowEnd: end,
      incompleteAddress: tp.incompleteAddress,
      expectedAddressCount: expected, scannedAddressCount: tp.scanned,
    });
    // **只有"真失败"才回落同源**(D-523 第 2 条原文列的三种:HTTP 错 / 限频 / 翻页未完 ——
    // 这些都会让 `tp.incompleteAddress` 非空)。**取全了、或纯预算用尽都不回落**——预算是
    // 独立登记的常量(第 6 条),用尽的处置是本轮如实判「核不了(覆盖 N%)」(与同源用尽预算的
    // 处置对称),不是"倒回去把同源也全量跑一遍"——那会让"预算独立"这件事失去意义
    // (相当于每轮最多花两份预算)。**不续扫**:取数不跨轮累计进度,没扫到的地址不会在下一个
    // 小时接着扫(该窗口已有 `ReconRun`,调度幂等跳过);这个窗口下一次取数是 T+1 / T+7 复核
    // (从头重取,T8c),再之后只能等手动回补(T9)。这两种情况下这一轮的结论仍然是第三方的,
    // `sourceKind` 仍是 `THIRD_PARTY`(取全了,或「核不了(覆盖 N%)」)。
    if (tpVerdict.resolvable || !tp.incompleteAddress) {
      return finish('THIRD_PARTY', tpVerdict, expected, tp.scanned, tp.written);
    }
    // 本轮用第三方真的失败(某地址 HTTP 错/翻页未完)→ 回落同源,重新跑一遍全新预算的同源扫描。
    // 已经写下的第三方观测(可能有部分成功的地址)不撤销——它们是 append-only 的真实证据,
    // 只是这一轮的"结论"改记同源。来源健康表上 `thirdPartySourceKey` 那一行已经如实记了
    // 失败(`runThirdParty` 内的 `recordSourceAttempt`),这里不用再补一次。
    const same = await runSameSource({ remaining: opts.requestBudget ?? chainEvidenceRequestBudget() });
    const verdict = windowVerdict({
      addressSetContinuous: true, addressSetGapDetail: null,
      headAt: headAt ?? new Date(0), windowEnd: end,
      incompleteAddress: same.incompleteAddress,
      expectedAddressCount: expected, scannedAddressCount: same.scanned,
    });
    return finishSame(verdict, expected, same.scanned, same.written);
  }

  // 没有第三方 key,或这条链第三方未实现:同源(现状不变)。
  const budget = { remaining: opts.requestBudget ?? chainEvidenceRequestBudget() };
  const same = await runSameSource(budget);
  const verdict = windowVerdict({
    // 走到这里 `continuity.continuous` 必为 true(不连续已在上面早退),
    // `windowVerdict` 这一位因此恒为 true/null——保留字段只是让它的入参形状保持完整。
    addressSetContinuous: true,
    addressSetGapDetail: null,
    headAt: headAt ?? new Date(0),
    windowEnd: end,
    incompleteAddress: same.incompleteAddress,
    expectedAddressCount: expected,
    scannedAddressCount: same.scanned,
  });
  return finishSame(verdict, expected, same.scanned, same.written);
}

export interface ChainEvidenceSweepEntry {
  tenantId: string;
  network: DepositNetwork;
  windowDate: string;
  status: 'complete' | 'unresolvable' | 'skipped_idempotent';
  reason?: string;
  expected: number;
  scanned: number;
  written: number;
  /** 本轮选址摘要(T7c):全扫 / 选址 · 计划 · 全集 · 截掉数 —— 调度快照里看得到「今天只扫了哪一部分」。幂等跳过的没有。 */
  scanPlan?: ChainEvidenceScanPlanSummary;
}

export interface ChainEvidenceSweepSummary extends SweepFailures {
  ranAt: string;
  entries: ChainEvidenceSweepEntry[];
  /** 声明了明细枚举、但本期取数未实现的网络(「未接入对账」,不当成「无异常」)。 */
  notWiredNetworks: DepositNetwork[];
}

/**
 * 定时任务本体(D-486 ⑥):每小时一轮,内部按各租户时区判「昨天的窗口已过日界 + 1 小时」
 * (照 `rebate-daily` 的做法);幂等按 (租户, 维度, 窗口)已有 `ReconRun` 就不重跑。
 *
 * 跨租户查询:`prisma.tenant.findMany({ where: { status: 'ACTIVE' } })` 只读 `Tenant`
 * 自己(没有 `tenantId` 列),之后逐租户用它自己的 `tenantId` 做等值条件查询——这是
 * `crossTenantSweeps.ts` 头部说的「条件展开写法能过守卫就不登记」那一类(与 `rebate-daily`
 * / `referral-daily` 同一个先例),不需要新登记一条跨租户豁免。
 *
 * ── 失败不留痕是本仓库钉过的一类缺陷(`sweepFailures.ts`)──────────────────────
 * **异常**(数据库挂了 / 节点整体连不上)与**「核不了」**(数据源没追上、翻页失败)是两件事:
 * 前者用 `failureNoter()` 计数并留痕(`tenantErrors` 整个租户塌了 / `itemErrors` 某个
 * 租户里某条链没跑成),不写 `ReconRun`,下一个小时会自然重试;后者是
 * `runChainEvidenceForTenantNetwork` 的正常返回值(写了一行「核不了」的 `ReconRun`,
 * 幂等短路,交给 T8 回补),**不计入失败计数** —— 按它标黄会让这一行长期黄着
 * (与 `cronDegraded.ts` 「幂等竞态输掉不算失败」同一条口径)。
 *
 * `onlyTenantIds`(与 `chainWatcher.scanAllOnce` 同名同用途):**只 E2E 用** ——
 * 共享测试库 `betting_test` 里可能存在别的会话留下的真实租户,而 E2E 会把
 * `TRONGRID_URL_NILE` 整进程覆盖成本地桩,不加租户过滤的话,全量 sweep 会把别的租户的
 * 真实地址喂进本用例的桩、往它们名下写假观测(L-189)。生产调用不传。
 *
 * ── 预算 / 请求间隔配置无效的告警(T7d,D-557)──────────────────────────────
 * 六项 env(四个预算 + Etherscan / TronScan 间隔)填错时各处取数一律回落默认值;**告警只在这里发**,
 * 每小时一轮,同一个告警 key(`opsAlert` 按 key 节流、改好后发恢复通知)。放在租户循环之前:
 * 配置是进程级的,与有没有租户、有没有轮到窗口无关。`reportConditionFn` **只给 E2E 注入收集器**,生产不传。
 */
export async function runChainEvidenceSweep(
  now = new Date(),
  opts: { onlyTenantIds?: string[]; reportConditionFn?: (alert: OpsAlert, failing: boolean) => Promise<unknown> } = {},
): Promise<ChainEvidenceSweepSummary> {
  const { problems } = chainEvidenceRateConfig();
  await (opts.reportConditionFn ?? reportCondition)(rateConfigAlert(problems), problems.length > 0);
  const entries: ChainEvidenceSweepEntry[] = [];
  const notWired = new Set<DepositNetwork>();
  const fail = failureNoter();
  const tenants = await prisma.tenant.findMany({
    where: { status: 'ACTIVE', ...(opts.onlyTenantIds ? { id: { in: opts.onlyTenantIds } } : {}) },
    select: { id: true },
  });
  for (const row of tenants) {
    try {
      const tenant = await prisma.tenant.findUnique({ where: { id: row.id } });
      if (!tenant) continue;
      const tzOffsetMin = await reportTzOf(tenant.id);
      const windowDate = tenantDayStr(new Date(now.getTime() - 24 * 3_600_000), tzOffsetMin);
      const { end } = dayWindowBounds(windowDate, tzOffsetMin);
      if (now.getTime() < end.getTime() + FULLY_SYNCED_BUFFER_MS) continue; // 昨天的窗口还没过"日界 + 1 小时"

      const tenantLive = new Set(liveNetworks(tenant));
      for (const network of ALL_NETWORKS) {
        if (!evidenceReady(network)) { notWired.add(network); continue; }
        // 2026-09-27 T7e:同源取数扩到 EVM 家族(ETHEREUM / ARBITRUM / ARBITRUM_SEPOLIA)。
        // 穷尽两族而不是「非 TRON 就 continue」——第三个家族出现时这里要显式决定,不许默默漏跑。
        const family = networkConfig(network).family;
        if (family !== 'TRON' && family !== 'EVM') continue;
        if (!isNetworkAllowed(network)) continue; // 生产默认排除测试网(ALLOW_TESTNET_DEPOSITS)
        if (!tenantLive.has(network)) continue; // 这个租户根本没启用这条链,取数没有意义

        try {
          const existing = await latestRun(tenant.id, dimensionOf(network), windowDate);
          if (existing) { entries.push({ tenantId: tenant.id, network, windowDate, status: 'skipped_idempotent', expected: existing.expectedCount ?? 0, scanned: existing.scannedCount ?? 0, written: 0 }); continue; }

          const r = family === 'TRON'
            ? await runChainEvidenceForTenantNetwork(tenant, network, windowDate, { trigger: 'SCHEDULED', now })
            : await runEvmChainEvidenceForTenantNetwork(tenant, network, windowDate, { trigger: 'SCHEDULED', now });
          entries.push({ tenantId: tenant.id, network, windowDate, status: r.status, reason: r.reason, expected: r.expected, scanned: r.scanned, written: r.written, ...(r.scanPlan ? { scanPlan: r.scanPlan } : {}) });
        } catch (e) {
          fail.noteItem(e); // 这个租户这条链这一轮没跑成(不是"核不了",是异常);没写 ReconRun,下一轮自然重试
        }
      }
    } catch (e) {
      fail.note(e); // 这个租户整体塌了(如取时区都失败)
    }
  }
  // 「声明了明细枚举、但未实现」的网络也要列出来,即便没有任何租户触发过上面的循环
  // (新装机没有任何 ACTIVE 租户时,notWired 集合仍然只由上面的 for 循环产生——
  // 显式兜底一遍全部声明表,保证结果不依赖"至少有一个租户跑过一次"这个偶然条件)。
  for (const network of ALL_NETWORKS) if (!evidenceReady(network)) notWired.add(network);
  return { ranAt: now.toISOString(), entries, notWiredNetworks: [...notWired].sort(), ...failureSummary(fail) };
}
