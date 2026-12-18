import type { DepositNetwork } from '@prisma/client';
import { wallToInstant } from './tenantWallTime';
import { DomainError } from './domainError';

/**
 * **链上独立取数 · 判定纯层**(战役「对账优化」T7a)。无 IO,不带 `server-only` —— IO 层
 * `chainEvidence.ts` 只把这里的结论落库,不许各自另判一遍(与 `reconEvidenceSpec.ts` /
 * `ledgerSpec.ts` 同一条纪律)。
 *
 * PRD `docs/prd/2026-09-22-reconciliation-system.md` §2.0.4(「取全了」判据)· §2.2.2
 * (地址集与覆盖)。
 */

export class ChainEvidenceSpecError extends DomainError {}

/** `CHAIN:<网络枚举值>`(D-486 ①)—— 取数层按链记维度,不按 D01/D02/D03 记;判断由 T8 勾对时按地址集做。 */
export function dimensionOf(network: DepositNetwork): string {
  return `CHAIN:${network}`;
}

/** `<网络枚举值>:SAME_SOURCE`(D-486 ③),与 `docs/data-model.md` 的 `TRON:THIRD_PARTY` 同一拼法。 */
export function sourceKeyOf(network: DepositNetwork): string {
  return `${network}:SAME_SOURCE`;
}

/** `<网络枚举值>:THIRD_PARTY`(T7b,D-523 第 2 条),与上面 `sourceKeyOf` 同一拼法,独立的来源健康表键。 */
export function thirdPartySourceKeyOf(network: DepositNetwork): string {
  return `${network}:THIRD_PARTY`;
}

/**
 * 租户日窗 `[日界, 下一日界)`,按租户时区。**复用 `wallToInstant`**(不新写一套"取年月日"
 * 逻辑),`windowDate` 只吃 `YYYY-MM-DD`。
 */
export function dayWindowBounds(windowDate: string, tzOffsetMin: number): { start: Date; end: Date } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(windowDate);
  if (!m) throw new ChainEvidenceSpecError(`dayWindowBounds: 不是 YYYY-MM-DD 格式的 windowDate: ${windowDate}`);
  const year = Number(m[1]); const month = Number(m[2]); const day = Number(m[3]);
  const start = wallToInstant({ year, month, day, hour: 0, minute: 0, second: 0 }, tzOffsetMin);
  // day+1 交给 `Date.UTC`(`wallToInstant` 内部用的正是它)自己做月末/年末进位,不手写"这个月有几天"。
  const end = wallToInstant({ year, month, day: day + 1, hour: 0, minute: 0, second: 0 }, tzOffsetMin);
  return { start, end };
}

/**
 * 「取全了」判据的缓冲(D-486 ⑤ / PRD §2.0.4):数据源自报的最新块时间 ≥ 窗口终点 + 缓冲。
 * **独立常量**,不与 EVM 落后读数(`chainLagSpec.ts`)或扫链的任何阈值共享。
 */
export const FULLY_SYNCED_BUFFER_MS = 60 * 60_000; // 1 小时

export interface WindowVerdictInput {
  /** 按 (租户, 链族) 核 `derivationIndex` 是否从 0 连续。 */
  addressSetContinuous: boolean;
  /** 不连续时的缺口描述(供「核不了(地址集不完整)」的原因文案用)。 */
  addressSetGapDetail?: string | null;
  /** 数据源自报的链头时间(如 TronGrid `getnowblock` 的块时间)。 */
  headAt: Date;
  /** 窗口终点。 */
  windowEnd: Date;
  /** 本轮第一个"尝试过但没翻到底"的地址(HTTP 失败 / 撞分页上限),没有则 `null`。 */
  incompleteAddress?: string | null;
  /** 应扫描的地址数(必扫集 + 当天该轮到的轮转集 + 出款/国库地址,去重后的总数)。 */
  expectedAddressCount: number;
  /** 本轮真正尝试过(拿到至少一次响应,不含因预算跳过)的地址数。 */
  scannedAddressCount: number;
}

export type WindowVerdict = { resolvable: true } | { resolvable: false; reason: string };

/**
 * 一个窗口「取全了」还是「核不了」,四条原因按下列优先级判(D-486 ⑤,本卡选定的顺序,
 * 写在这里免得下一个人猜):
 *   ① 地址集不完整(结构性,连时间窗都没意义) → 「核不了(地址集不完整)」
 *   ② 节点未追上(链头没到窗口终点+缓冲,翻了也可能翻不全) → 「核不了(节点未追上)」
 *   ③ 有具体某个地址翻页未完(HTTP 失败/撞分页上限) → 「核不了(地址 X 翻页未完)」
 *   ④ 前三条都过,但因预算等原因没扫到 100% 的地址 → 「核不了(覆盖 N%)」
 * 四条都不命中 → 「取全了」。
 */
export function windowVerdict(input: WindowVerdictInput): WindowVerdict {
  if (!input.addressSetContinuous) {
    return {
      resolvable: false,
      reason: `地址集不完整${input.addressSetGapDetail ? `(${input.addressSetGapDetail})` : ''}`,
    };
  }
  if (input.headAt.getTime() < input.windowEnd.getTime() + FULLY_SYNCED_BUFFER_MS) {
    return { resolvable: false, reason: '节点未追上' };
  }
  if (input.incompleteAddress) {
    return { resolvable: false, reason: `地址 ${input.incompleteAddress} 翻页未完` };
  }
  if (input.expectedAddressCount > 0 && input.scannedAddressCount < input.expectedAddressCount) {
    const pct = Math.floor((input.scannedAddressCount / input.expectedAddressCount) * 100);
    return { resolvable: false, reason: `覆盖 ${pct}%` };
  }
  return { resolvable: true };
}

export type ContinuityVerdict = { continuous: true } | { continuous: false; gap: string };

/**
 * 地址集完整性:按 (租户, 链族) 核 `derivationIndex` 从 0 开始连续。`null` 视为"没有序号"
 * 直接忽略(legacy 行,不参与连续性判断,也不计入 gap)。空集合(这个链族还没有任何地址)
 * 视为连续 —— 新租户没充值地址是正常状态,不该被判"地址集不完整"。
 */
export function derivationIndexContinuity(indices: readonly (number | null)[]): ContinuityVerdict {
  const nums = [...new Set(indices.filter((n): n is number => n !== null))].sort((a, b) => a - b);
  if (nums.length === 0) return { continuous: true };
  if (nums[0] !== 0) return { continuous: false, gap: `从 ${nums[0]} 开始,不是 0` };
  for (let i = 1; i < nums.length; i++) {
    if (nums[i] !== nums[i - 1] + 1) return { continuous: false, gap: `缺 ${nums[i - 1] + 1}` };
  }
  return { continuous: true };
}

export interface AddressForSplit {
  address: string;
  derivationIndex: number | null;
}

export interface DailySplitResult {
  /** 必扫集里今天要扫的地址(不受轮转影响,天天都扫)。 */
  required: string[];
  /** 轮转集里今天轮到的那部分(其余地址等下一个 7 天周期内的自己那天)。 */
  rotationDueToday: string[];
}

/**
 * 每日必扫集 + 7 天轮转集(D-486 ④,PRD §2.2.2)。
 *
 * `alwaysRequired` = 出款 / 国库地址 ∪ 有过 `CREDITED` 充值订单的地址(D-489;不读
 * `watchUntil`,见 `chainEvidence.ts` 头部关于为什么不读 `watchUntil` 的说明)。
 * `dayIndex` 是任意稳定起点数的自然日序号(调用方传 `Math.floor(窗口起点毫秒 / 86400000)`
 * 这类值),按 7 取模决定轮转集里今天轮到谁 —— **没有 `derivationIndex` 的地址并入第 0 组**
 * (不静默跳过;它同时会被 `derivationIndexContinuity` 报成"地址集不完整",两条互不遮盖)。
 */
export function splitDailyAndRotation(
  addresses: readonly AddressForSplit[],
  alwaysRequired: ReadonlySet<string>,
  dayIndex: number,
): DailySplitResult {
  const required: string[] = [];
  const rotationDueToday: string[] = [];
  const todayGroup = ((dayIndex % 7) + 7) % 7;
  for (const a of addresses) {
    if (alwaysRequired.has(a.address)) { required.push(a.address); continue; }
    const idx = a.derivationIndex ?? 0;
    const group = ((idx % 7) + 7) % 7;
    if (group === todayGroup) rotationDueToday.push(a.address);
  }
  return { required, rotationDueToday };
}

/**
 * ════════════════════════════════════════════════════════════════════════════
 * 超预算时的选址(战役「对账优化」T7c,D-539 · D-555)。TRON 与 EVM 共用。
 * ════════════════════════════════════════════════════════════════════════════
 *
 * 原先「入过账的地址天天全扫」:入过账的一多,一轮预算扫不完 → 覆盖 < 100% → 窗口「核不了」→
 * D01/D02/D03 整轮继承、不做勾对(整片停摆,不是查得慢)。现在按地址数自动切两种模式:
 *
 * · **全扫(FULL)**:现行全集(金库 ∪ 入过账的 ∪ 从没入过账里今天轮到那组)≤ 一轮容量 →
 *   与改前**逐字相同**(同一段 `splitDailyAndRotation` 调用,同一个「此刻入过账」集合)。
 * · **选址(SELECTED)**:装不下 → 计划 = 金库 > 当天有动账 > 入过账但当天没动账、今天轮到那组 >
 *   从没入过账、今天轮到那组(按这个优先级排,仍超容量就从尾部截掉)。**应扫数 = 计划大小**
 *   (截掉之前的),被截掉的计「应扫未扫」,覆盖率如实 < 100%。
 *
 * **可复现**(D-555 第 5 条):选址只看「截点」(窗口止 + D01 候选缓冲)之前的库内事实 ——
 * 入过账池按**首次入账时刻**早于截点、地址按**建档时刻**早于截点;同一窗口 T+1 / T+7 复核
 * 重新取数时得到同一个计划(复核轮只认本轮取到的事实,计划漂了等于换了一批地址去核)。
 * 全扫模式不承诺这一点(它与改前逐字相同,改前本来就按「此刻」取)。
 *
 * **只看当天**(D-555 勘误 D-539):轮到某地址那天只取它当天的转账,另外 6 天打进它的钱
 * 同源 / 第三方都看不到 —— 是否要「轮到那天回看 7 天」待 PO 定,不在这里。
 *
 * 地址归一由调用方传 `keyOf`(IO 层用 `payoutChainCheck.addrKey`:EVM 转小写、TRON 解码成
 * hex20,**不转小写**);计划里写回的永远是地址的**原样字符串**(充值地址取建档时的写法,
 * 金库取登记时的写法),所以 TRON 的 base58 不会被改写。
 */
export type EvidenceScanMode = 'FULL' | 'SELECTED';

/**
 * 一轮容量 = 这一轮预算最多能覆盖几个地址。**换算只写这一处**(D-555 第 1 条):
 * TRON 按「每地址每代币至少 1 次请求」(TronGrid 同源按代币逐个翻,是两源里贵的那边);
 * EVM 按「每地址收付 2 次」(Etherscan 第三方按地址 × 方向各一次,是两源里贵的那边)。
 */
export function evidenceScanCapacity(family: 'TRON' | 'EVM', requestBudget: number, tokenCount: number): number {
  return Math.max(0, Math.floor(requestBudget / evidenceRequestsPerAddress(family, tokenCount)));
}

/** 一个地址一轮至少要几次请求(一轮容量的换算因子,口径见 {@link evidenceScanCapacity})。 */
export function evidenceRequestsPerAddress(family: 'TRON' | 'EVM', tokenCount: number): number {
  return family === 'TRON' ? Math.max(1, tokenCount) : 2;
}

/**
 * 本轮容量**及它由哪几个数算出来**(T9b,D-572 第 2 条):落进 `CHAIN:<网络>` 那一行 `ReconRun.scanPlan`,
 * 页面悬停给运营看「今天为什么只扫了这么多」。**只存数值,不存任何 key、key 哈希或 key 来源**。
 */
export interface EvidenceScanCapacityDetail {
  /** 一轮最多扫几个地址(本轮实际用的那个数)。 */
  capacity: number;
  /** `true` = 容量是测试注入的(`opts.scanCapacity`),不是由下面几个数算出来的;生产恒为 `false`。 */
  injected: boolean;
  /** 一个地址一轮至少几次请求(TRON = 代币数,EVM = 2)。 */
  requestsPerAddress: number;
  /** 同源每轮请求预算(env 生效值)。 */
  sameSourceBudget: number;
  /** 第三方每轮请求预算(env 生效值)。容量取两份预算里较小的那份。 */
  thirdPartyBudget: number;
  /** 第三方两次请求之间的最小间隔(毫秒,TRON = TronScan、EVM = Etherscan 每个 key)。 */
  thirdPartyGapMs: number;
}

export function evidenceScanCapacityDetail(
  family: 'TRON' | 'EVM',
  input: { sameSourceBudget: number; thirdPartyBudget: number; thirdPartyGapMs: number; tokenCount: number; injectedCapacity?: number },
): EvidenceScanCapacityDetail {
  const derived = evidenceScanCapacity(family, Math.min(input.sameSourceBudget, input.thirdPartyBudget), input.tokenCount);
  const injected = input.injectedCapacity !== undefined;
  return {
    capacity: injected ? input.injectedCapacity! : derived,
    injected,
    requestsPerAddress: evidenceRequestsPerAddress(family, input.tokenCount),
    sameSourceBudget: input.sameSourceBudget,
    thirdPartyBudget: input.thirdPartyBudget,
    thirdPartyGapMs: input.thirdPartyGapMs,
  };
}

export interface ScanPlanAddress extends AddressForSplit {
  /** 这条充值地址的建档时刻(`DepositAddress.createdAt`);截点之后建的不进选址计划。 */
  createdAt: Date;
}

export interface EvidenceScanPlanInput {
  /** 本链族全部充值地址(与连续性检查同一份查询结果)。 */
  addresses: readonly ScanPlanAddress[];
  /** 金库 / 出款地址(登记时的写法)。 */
  treasury: readonly string[];
  /** 此刻入过账的地址(`DepositOrder` 原样写法)→ 首次入账时刻。全扫模式只用键,选址模式按时刻截。 */
  creditedFirstAt: ReadonlyMap<string, Date>;
  /** 窗口内有动账的地址(充值单地址 ∪ 归集源地址,原样写法,可能大小写混写 / 可能不是本族地址)。 */
  activeInWindow: readonly string[];
  /** 自然日序号(与 `splitDailyAndRotation` 同一个值),按 7 取模决定今天轮到哪组。 */
  dayIndex: number;
  /** 一轮容量(`evidenceScanCapacity`)。 */
  capacity: number;
  /** 截点 = 窗口止 + D01 候选缓冲。 */
  cutoff: Date;
  /** 地址归一(去重用),不改写输出。 */
  keyOf: (address: string) => string;
}

export interface EvidenceScanPlanCounts {
  treasury: number;
  active: number;
  creditedRotation: number;
  neverCreditedRotation: number;
}

export interface EvidenceScanPlan {
  mode: EvidenceScanMode;
  /** 本轮真的去扫的地址(按优先级排好、已截断)。 */
  toScan: string[];
  /** 应扫数 = 计划大小(截断前)。全扫模式 = 全集大小。 */
  planned: number;
  /** 现行全集大小(改前算法算出来的那个数),给运营对照「今天只扫了哪一部分」。 */
  fullSet: number;
  /** 计划里因容量被截掉、计「应扫未扫」的个数。 */
  truncated: number;
  /** 选址模式下各档个数(截断前);全扫模式为 `null`。 */
  counts: EvidenceScanPlanCounts | null;
}

function rotationGroupOf(n: number): number {
  return ((n % 7) + 7) % 7;
}

/** 选址计划(见上方段头)。纯函数:同一份输入永远同一份输出。 */
export function evidenceScanPlan(input: EvidenceScanPlanInput): EvidenceScanPlan {
  // ── 全集:与改前 `chainEvidence.ts` / `chainEvidenceEvm.ts` 的选址段逐字同一算法 ──
  const alwaysRequired = new Set<string>([...input.treasury, ...input.creditedFirstAt.keys()]);
  const { required, rotationDueToday } = splitDailyAndRotation(input.addresses, alwaysRequired, input.dayIndex);
  const fullSet = [...new Set([...required, ...rotationDueToday, ...input.treasury])];
  const capacity = Math.max(0, Math.floor(input.capacity));
  if (fullSet.length <= capacity) {
    return { mode: 'FULL', toScan: fullSet, planned: fullSet.length, fullSet: fullSet.length, truncated: 0, counts: null };
  }

  // ── 选址 ──
  const cut = input.cutoff.getTime();
  const todayGroup = rotationGroupOf(input.dayIndex);
  const known = input.addresses
    .filter((a) => a.createdAt.getTime() < cut)
    .sort((a, b) => (a.derivationIndex ?? 0) - (b.derivationIndex ?? 0) || (a.address < b.address ? -1 : a.address > b.address ? 1 : 0));
  const creditedKeys = new Set<string>();
  for (const [addr, at] of input.creditedFirstAt) if (at.getTime() < cut) creditedKeys.add(input.keyOf(addr));
  const activeKeys = new Set(input.activeInWindow.map((a) => input.keyOf(a)));

  const taken = new Set<string>();
  const treasury: string[] = [];
  for (const t of input.treasury) {
    const k = input.keyOf(t);
    if (taken.has(k)) continue;
    taken.add(k); treasury.push(t);
  }
  // 当天动账只认本族已建档的充值地址(写回建档时的原样写法;别的族 / 不认识的地址不进计划)。
  const active: string[] = [];
  for (const a of known) {
    const k = input.keyOf(a.address);
    if (taken.has(k) || !activeKeys.has(k)) continue;
    taken.add(k); active.push(a.address);
  }
  const creditedRotation: string[] = [];
  const neverCreditedRotation: string[] = [];
  for (const a of known) {
    const k = input.keyOf(a.address);
    if (taken.has(k)) continue;
    if (rotationGroupOf(a.derivationIndex ?? 0) !== todayGroup) continue; // 没有序号的并入第 0 组,与 splitDailyAndRotation 一致
    taken.add(k);
    (creditedKeys.has(k) ? creditedRotation : neverCreditedRotation).push(a.address);
  }

  const plan = [...treasury, ...active, ...creditedRotation, ...neverCreditedRotation];
  const toScan = plan.slice(0, capacity);
  return {
    mode: 'SELECTED', toScan, planned: plan.length, fullSet: fullSet.length, truncated: plan.length - toScan.length,
    counts: { treasury: treasury.length, active: active.length, creditedRotation: creditedRotation.length, neverCreditedRotation: neverCreditedRotation.length },
  };
}

/**
 * **`CHAIN:<网络>` 行 `ReconRun.scanPlan` 的落库形状**(T9b,D-570 / D-572)= 本轮计划摘要(去掉地址清单)+ 本轮容量。
 * **全扫也写**(截掉 0)—— 否则「没截断」与「没记录」分不清;早退轮次(没节点 / 地址集不完整,还没算出计划)不写。
 * 读侧解析与文案在 `cryptoReconRunsViewSpec.ts`;`version` 变了读侧按「无法解读」显示,不猜。
 */
export const SCAN_PLAN_RECORD_VERSION = 1;

export interface EvidenceScanPlanRecord {
  version: typeof SCAN_PLAN_RECORD_VERSION;
  mode: EvidenceScanMode;
  /** 应扫数 = 计划大小(截断前)。全扫模式 = 全集大小。 */
  planned: number;
  /** 现行全集大小。 */
  fullSet: number;
  /** 计划里因容量被截掉、计「应扫未扫」的个数;本轮真去扫的 = `planned − truncated`。 */
  truncated: number;
  /** 选址模式下各档个数(截断前);全扫模式为 `null`。 */
  counts: EvidenceScanPlanCounts | null;
  capacity: EvidenceScanCapacityDetail;
}

export function evidenceScanPlanRecord(
  plan: Pick<EvidenceScanPlan, 'mode' | 'planned' | 'fullSet' | 'truncated' | 'counts'>, capacity: EvidenceScanCapacityDetail,
): EvidenceScanPlanRecord {
  return {
    version: SCAN_PLAN_RECORD_VERSION, mode: plan.mode, planned: plan.planned, fullSet: plan.fullSet, truncated: plan.truncated,
    counts: plan.counts ? { ...plan.counts } : null, capacity: { ...capacity },
  };
}

/** 选址模式下写进「核不了」原因的后缀 —— 运营从结论里看得到「今天只扫了哪一部分」。全扫模式返回空串。 */
export function scanPlanReasonSuffix(plan: Pick<EvidenceScanPlan, 'mode' | 'planned' | 'fullSet' | 'truncated'>): string {
  if (plan.mode !== 'SELECTED') return '';
  return `(选址:计划 ${plan.planned} 个 / 全集 ${plan.fullSet} 个,截掉 ${plan.truncated} 个)`;
}

/**
 * ════════════════════════════════════════════════════════════════════════════
 * EVM(Ethereum / Arbitrum One / Arbitrum Sepolia)专属的纯判定(战役「对账优化」T7e,
 * D-494)。TRON 用不到这一段——EVM 没有「按地址查转账」的接口,要用 `eth_getLogs`
 * 按区块区间查 Transfer 事件,地址放进 topic 过滤,所以多出「怎么分组」「区块区间怎么切」
 * 「确认数够不够」三类判断,TRON 那边没有对应物。
 * ════════════════════════════════════════════════════════════════════════════
 */

/**
 * 一次 `eth_getLogs` 最多放几个地址的 topic 过滤(D-494②)。与
 * `src/integrations/chainWatcher.ts` 的 `TOPIC_CHUNK` 同一个数,**各自独立登记**——
 * 取数层不 import 扫链本体(独立性边界),不建立耦合。
 */
export const EVM_ADDRESS_GROUP_SIZE = 200;

/** 把地址集合按 `EVM_ADDRESS_GROUP_SIZE` 分组(D-494②:一次 `getLogs` 最多 200 个地址)。 */
export function groupEvmAddresses(addresses: readonly string[], size: number = EVM_ADDRESS_GROUP_SIZE): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < addresses.length; i += size) out.push([...addresses.slice(i, i + size)]);
  return out;
}

/** 默认区块切片大小(D-494④,独立常量,不与出款探针的 `PAGE`/`MAX_LOOKBACK` 共享)。 */
export const DEFAULT_EVM_SLICE_BLOCKS = 2000;

export type EvmSliceStep =
  | { action: 'retry'; nextSize: number }
  | { action: 'unresolvable'; reason: string };

/**
 * 一次按当前段大小请求报错之后怎么办(D-494④):对半;已经切到 1 块仍报错 →
 * 这个窗口「核不了」并写明原因。**不推进扫描起点**——调用方用更小的段重新请求同一段区间。
 */
export function nextEvmSliceStep(currentSize: number): EvmSliceStep {
  if (currentSize <= 1) {
    return { action: 'unresolvable', reason: '区间过大或结果过多,已切到 1 块仍报错' };
  }
  return { action: 'retry', nextSize: Math.max(1, Math.floor(currentSize / 2)) };
}

/** Arbitrum 两种切法(D-494⑤):地址 topic 过滤(段自适应)/ 按合约全量拉取 + 本地按地址过滤。 */
export type EvmSliceStrategy = 'ADDRESS_TOPIC_FILTER' | 'FULL_CONTRACT_SCAN';

export interface EvmConfirmationInput {
  /** 数据源自报的链头块号。 */
  headBlock: number;
  /** 窗口终点对应的块号(二分找到的那个块,可能被夹到 `headBlock`)。 */
  windowEndBlock: number;
  /** 这条链要求的确认数(读 `networkSpec.ts`:Ethereum 12、Arbitrum 20)。 */
  requiredConfirmations: number;
}

/** 窗口终点那个块,链头此刻有没有给它攒够所需确认数。 */
export function evmConfirmationsMet(input: EvmConfirmationInput): boolean {
  return (input.headBlock - input.windowEndBlock + 1) >= input.requiredConfirmations;
}

/**
 * EVM 版「取全了」判据(D-494③):**在 T7a 的四条(`windowVerdict`)之外再加一条**——
 * 地址集连续性照旧最先判(结构性问题,与时间窗无关);连续之后先判确认数是否够,
 * 不够就「核不了(节点未追上)」,不必再看别的(块可能还会被重组,翻了也不算数);
 * 确认数够了才交给 `windowVerdict` 走剩下三条(节点未追上的时间缓冲 / 翻页未完 / 覆盖率)。
 */
export function windowVerdictEvm(input: WindowVerdictInput & EvmConfirmationInput): WindowVerdict {
  if (!input.addressSetContinuous) return windowVerdict(input);
  if (!evmConfirmationsMet(input)) {
    return { resolvable: false, reason: '节点未追上(确认数不足)' };
  }
  return windowVerdict(input);
}
