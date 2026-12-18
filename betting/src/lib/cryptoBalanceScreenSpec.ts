/**
 * **加密地址余额筛查(D04)与代币冻结检查 · 判定纯层**(T8d,战役「对账优化」)。无 IO、不带 `server-only`。
 *
 * PRD `docs/prd/2026-09-22-reconciliation-system.md` §2.2.6 · §3.4;任务卡
 * `docs/campaigns/2026-09-02-对账优化/task-08d-地址余额筛查与冻结.md` §1(D-517)。
 * IO 层在 `cryptoBalanceScreen.ts`,本文件只放「怎么算、怎么判」:
 *
 *   · 应有余额(每地址 × 每代币,原始单位)= Σ 已入账转入 + Σ 低于最小额留痕 − Σ 非 MISMATCH 归集转出,
 *     只算 `createdAt ≤ 截止时刻` 的单据(截止 = 读余额的块时间 / 读取时刻 − 10 分钟缓冲);
 *   · 实读 = 应有 → 一致;实读 ≠ 应有 → 「覆盖存疑」(**不建单**,只计数 + 写一条观测,由逐笔层去追);
 *   · 冻结:发行方黑名单只读接口返回 true → `token_frozen`(严重、不可自愈);
 *   · 预算与轮转:每轮读多少个充值地址、从哪个位置开始读(没轮到的下一轮接着读);
 *   · 本轮结论四数 + 覆盖率。
 *
 * ── 四数怎么记(我选的口径,写在这里免得下一个人各记各的)───────────────────────────
 * 一个「检查项」= 一次余额比对(充值地址 × 代币)或一次冻结查询(地址 × 有冻结接口的代币)。
 *   · `consistentCount` = 余额一致 + 冻结查询「未冻结」;
 *   · `mismatchCount`   = 冻结查询「已冻结」(进差错台的只有这一类);
 *   · `pendingCount`    = 覆盖存疑(不建单,等逐笔层 D01 / D03 在下一轮给出结论 —— 所以记「待处理」,
 *                          不记「不一致」:`ReconRun.mismatchCount` 的语义是「已进差错台」);
 *   · `unresolvableCount` = 取余额 / 冻结查询失败、预算没轮到、单据缺代币合约算不了应有;
 *   · `expectedCount` / `scannedCount` = 应做 / 实际做成的检查项数,覆盖率 = 二者之比。
 */
import type { DepositNetwork } from '@prisma/client';
import { DomainError } from './domainError';
import { usdCentsFromBaseUnits } from './fundsMath';

/** 纯层内部不变量被破坏(调用方传了认不出的输入)。继承 `DomainError` 只为不撞裸抛错基线锁。 */
export class BalanceScreenSpecError extends DomainError {}

// ── 常量 ────────────────────────────────────────────────────────────────────────

/**
 * 每轮(租户 × 网络)最多做多少次**逻辑读**(一次余额读或一次冻结查询算 1 次,与传输方式无关:
 * EVM 走 Multicall3 聚合,几百次逻辑读打包成一次 `eth_call`;TRON 每次逻辑读就是一次 HTTP)。
 * 独立常量,不借偿付那一轮的任何配置。按链族分开,因为两族的单次成本差两个数量级:
 *   · EVM 20000 次 ≈ 67 次聚合调用(每次 300 读),对节点配额可以忽略;
 *   · TRON 过进程内共享的 1.2 秒节流闸,1500 次 ≈ 30 分钟 —— 再多会把同进程的扫链 / 取数饿住。
 * 用完即停,没读到的计入「核不了(覆盖 N%)」,下一轮按轮转从下一段接着读(见 {@link planScreenRound})。
 */
export const D04_READ_BUDGET: Readonly<Record<'EVM' | 'TRON', number>> = { EVM: 20_000, TRON: 1_500 };

/** Multicall3 一次聚合多少个读(主网实测 300 读一次成功,见 verify/t8d/冻结接口实测.md)。 */
export const D04_EVM_MULTICALL_CHUNK = 300;

/** ERC20 / TRC20 `balanceOf(address)` 选择器。 */
export const BALANCE_OF_SELECTOR = '0x70a08231';

// ── 代币 → 冻结接口 能力表 ─────────────────────────────────────────────────────

/** 发行方黑名单只读接口的函数签名(主网实测过的只有这两种)。 */
export type FreezeFn = 'isBlackListed(address)' | 'isBlacklisted(address)';

export const FREEZE_FN_SELECTOR: Readonly<Record<FreezeFn, string>> = {
  'isBlackListed(address)': '0xe47d6060',
  'isBlacklisted(address)': '0xfe575a87',
};

export interface FreezeCapability {
  network: DepositNetwork;
  symbol: string;
  /** 与 `networkSpec.ts` 的 `defaultContract` 逐字一致(守卫钉着)。 */
  contract: string;
  /** `null` = 这个代币没有发行方冻结接口,冻结检查「不适用」。 */
  fn: FreezeFn | null;
  /** 主网只读实测的结论(2026-09-28,见 `verify/t8d/冻结接口实测.md`)。 */
  verified: string;
}

/**
 * 「代币 → 冻结接口」能力表(任务卡 §1 第 6 条)。**与 `networkSpec.ts` 代币清单一一对应**
 * (`test/cryptoBalanceScreenSpec.test.ts` 钉着:清单里每个币都必须在这里有一行,不许漏登 ——
 * 漏登的币在 IO 层会被记成「冻结接口未登记 → 核不了」,不会被当成「不适用」静默放过)。
 * 函数名逐个在主网上用 `eth_call` / `triggerconstantcontract` 读过:另一种写法一律 revert,
 * 所以两种写法不能互相兜底,必须按币登记。
 */
export const TOKEN_FREEZE_CAPABILITIES: readonly FreezeCapability[] = [
  { network: 'TRON', symbol: 'USDT', contract: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', fn: 'isBlackListed(address)', verified: '正常地址 0 · 已拉黑地址 1;isBlacklisted 写法 revert' },
  { network: 'TRON', symbol: 'USDD', contract: 'TXDk8mbtRbXeYuMNS83CfKPaYYT8XWv9Hz', fn: null, verified: '两种写法都 revert,链上无 AddedBlackList 事件 → 不适用' },
  { network: 'ETHEREUM', symbol: 'USDT', contract: '0xdAC17F958D2ee523a2206206994597C13D831ec7', fn: 'isBlackListed(address)', verified: '正常地址 0 · 已拉黑地址 1;isBlacklisted 写法 revert' },
  { network: 'ETHEREUM', symbol: 'USDC', contract: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', fn: 'isBlacklisted(address)', verified: '正常地址 0 · 已拉黑地址 1;isBlackListed 写法 revert' },
  { network: 'ETHEREUM', symbol: 'DAI', contract: '0x6B175474E89094C44Da98b954EedeAC495271d0F', fn: null, verified: '两种写法都 revert(DAI 没有发行方冻结)→ 不适用' },
  { network: 'ARBITRUM', symbol: 'USDC', contract: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', fn: 'isBlacklisted(address)', verified: '正常地址 0 · 已拉黑地址 1;isBlackListed 写法 revert' },
  { network: 'ARBITRUM_SEPOLIA', symbol: 'USDC', contract: '0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d', fn: 'isBlacklisted(address)', verified: '正常地址 0;拉黑返回值未实测(链上 10 个曾拉黑地址都已解除)' },
  { network: 'NILE', symbol: 'USDT', contract: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf', fn: 'isBlackListed(address)', verified: '正常地址 0 · 已拉黑地址 1;isBlacklisted 写法 revert' },
];

export type FreezeCapabilityLookup =
  | { kind: 'fn'; fn: FreezeFn }
  | { kind: 'not_applicable' }
  /** 这个合约不在能力表里(多半是 env 覆盖了合约地址):查不了,**不许**当「不适用」放过。 */
  | { kind: 'unregistered' };

export function freezeCapabilityOf(network: DepositNetwork, contract: string, family: 'EVM' | 'TRON'): FreezeCapabilityLookup {
  const want = contractKey(contract, family);
  const row = TOKEN_FREEZE_CAPABILITIES.find((c) => c.network === network && contractKey(c.contract, family) === want);
  if (!row) return { kind: 'unregistered' };
  return row.fn ? { kind: 'fn', fn: row.fn } : { kind: 'not_applicable' };
}

// ── 地址 / 合约归一(EVM 大小写不敏感、TRON 精确比 —— 与 custody / sweepVerifySpec 同一先例)──

export function addressKey(address: string, family: 'EVM' | 'TRON'): string {
  return family === 'EVM' ? address.toLowerCase() : address;
}
export function contractKey(contract: string, family: 'EVM' | 'TRON'): string {
  return family === 'EVM' ? contract.toLowerCase() : contract;
}

// ── 读回来的原始值解码 ─────────────────────────────────────────────────────────

/**
 * 解码 ABI `bool` 返回值(32 字节)。**只认 0 与 1**:空串、`0x`、revert 的空结果、长度不对、
 * 其余数值一律抛错 —— 调用方据此记「核不了」。把认不出的返回值当成「未冻结」,
 * 等于把「没查到」说成「查过了、没事」(主网实测:TRON 上调不存在的函数会返回
 * `result.result = true` + `constant_result = [""]`,看起来像成功)。
 */
export function decodeAbiBool(hex: string): boolean {
  const h = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (!/^[0-9a-fA-F]{64}$/.test(h)) throw new BalanceScreenSpecError(`冻结查询返回值不是 32 字节的 bool:「${hex.slice(0, 20)}」`);
  const v = BigInt('0x' + h);
  if (v === 0n) return false;
  if (v === 1n) return true;
  throw new BalanceScreenSpecError(`冻结查询返回值不是 0 或 1:${v.toString()}`);
}

/** 解码 ABI `uint256`(余额)。同样只认恰好 32 字节,其余抛错(不当 0)。 */
export function decodeAbiUint(hex: string): bigint {
  const h = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (!/^[0-9a-fA-F]{64}$/.test(h)) throw new BalanceScreenSpecError(`余额返回值不是 32 字节的 uint256:「${hex.slice(0, 20)}」`);
  return BigInt('0x' + h);
}

// ── 应有余额 ────────────────────────────────────────────────────────────────────

export interface ScreenOrderRow {
  address: string | null;
  status: string;
  tokenContract: string | null;
  receivedBaseUnits: bigint | null;
  createdAt: Date;
  metadata: unknown;
}

export interface ScreenSweepRow {
  fromAddress: string;
  status: string;
  tokenContract: string;
  baseUnits: bigint;
  createdAt: Date;
}

// ── 「应有余额」两条判据:D04(本文件)与准调节表(T15,`reconBalanceSheet.ts`)共用 ────────────
//
// 「哪些充值单计入应有余额」「哪些归集不扣」只在这里定一次:D04 逐地址在内存里判(`isCountedDeposit` /
// `isCountedSweep`),调节表按通道在库里聚合(`countedDepositWhere` / `countedSweepWhere`)—— 两种形状
// **都从下面这三个常量推出**,改一处两边一起变(`test/cryptoBalanceScreenSpec.test.ts` 钉着两种形状逐项一致)。
// 抽出来之前 D04 的判据是写在循环里的字面量;抽出后 D04 行为一字不变(同一文件的单测 + D04 E2E 改前改后对比为证)。

/** 计入应有余额的已入账状态。 */
export const COUNTED_DEPOSIT_STATUS = 'CREDITED' as const;
/** 低于最小额留痕单的标记(`deposits.ts` 写入点:`status = FAILED` + `metadata.skipped = 'below_min'`)。 */
export const BELOW_MIN_TRACE = { status: 'FAILED', metaKey: 'skipped', metaValue: 'below_min' } as const;
/** 不扣的归集状态:验真没过的归集回报 —— 它可能根本没发生。 */
export const UNCOUNTED_SWEEP_STATUS = 'MISMATCH' as const;

/** 低于最小额留痕单:`status = FAILED` 且 `metadata.skipped = 'below_min'`(`deposits.ts` 写入点)。 */
export function isBelowMinTrace(row: Pick<ScreenOrderRow, 'status' | 'metadata'>): boolean {
  if (row.status !== BELOW_MIN_TRACE.status) return false;
  const m = row.metadata;
  return !!m && typeof m === 'object' && !Array.isArray(m) && (m as Record<string, unknown>)[BELOW_MIN_TRACE.metaKey] === BELOW_MIN_TRACE.metaValue;
}

/** 这张充值单计不计入应有余额:已入账,或低于最小额留痕(钱到了链上、只是没给玩家入账)。 */
export function isCountedDeposit(row: Pick<ScreenOrderRow, 'status' | 'metadata'>): boolean {
  return row.status === COUNTED_DEPOSIT_STATUS || isBelowMinTrace(row);
}

/** 这条归集扣不扣应有余额:除验真没过(`MISMATCH`)以外都扣。 */
export function isCountedSweep(row: Pick<ScreenSweepRow, 'status'>): boolean {
  return row.status !== UNCOUNTED_SWEEP_STATUS;
}

/**
 * {@link isCountedDeposit} 的库条件形状(给按通道聚合用,调用方再叠加租户 / 网络 / 时点 / 地址条件)。
 * 返回普通对象,本文件不 import Prisma 运行时。
 */
export function countedDepositWhere(): { OR: [{ status: typeof COUNTED_DEPOSIT_STATUS }, { status: typeof BELOW_MIN_TRACE.status; metadata: { path: [typeof BELOW_MIN_TRACE.metaKey]; equals: typeof BELOW_MIN_TRACE.metaValue } }] } {
  return {
    OR: [
      { status: COUNTED_DEPOSIT_STATUS },
      { status: BELOW_MIN_TRACE.status, metadata: { path: [BELOW_MIN_TRACE.metaKey], equals: BELOW_MIN_TRACE.metaValue } },
    ],
  };
}

/** {@link isCountedSweep} 的库条件形状。 */
export function countedSweepWhere(): { status: { not: typeof UNCOUNTED_SWEEP_STATUS } } {
  return { status: { not: UNCOUNTED_SWEEP_STATUS } };
}

/** 这笔单据属于哪个代币。空合约(一链一币年代的存量行)只在这条链恰好一个币时归给它,否则算不了。 */
function attributeContract(contract: string | null, tokens: readonly string[], family: 'EVM' | 'TRON'): string | null {
  if (contract && contract.length > 0) return contractKey(contract, family);
  return tokens.length === 1 ? contractKey(tokens[0], family) : null;
}

export interface ExpectedBalanceResult {
  /** 合约键 → 应有余额(原始单位)。本链登记的每个代币都有一项(没有单据 = 0)。 */
  byContract: Map<string, bigint>;
  /** 有单据归不到代币(缺合约且本链多币,或已入账单缺原始金额)→ 这个地址的余额比对全部算不了。 */
  unattributable: number;
}

/**
 * **一个地址**的应有余额(每个代币,原始单位)。`orders` / `sweeps` 由 IO 层按地址取来,原样传入 ——
 * 状态、留痕标记、时点、MISMATCH 的过滤全在这里做,不在查询条件里做(证伪能打到这一层)。
 */
export function expectedBalanceForAddress(input: {
  family: 'EVM' | 'TRON';
  tokens: readonly string[];
  cutoff: Date;
  orders: readonly ScreenOrderRow[];
  sweeps: readonly ScreenSweepRow[];
}): ExpectedBalanceResult {
  const byContract = new Map<string, bigint>(input.tokens.map((t) => [contractKey(t, input.family), 0n]));
  let unattributable = 0;
  const cut = input.cutoff.getTime();
  for (const o of input.orders) {
    if (!isCountedDeposit(o)) continue;
    if (o.createdAt.getTime() > cut) continue; // 缓冲内落地的不计入(下一轮自然计入)
    const key = attributeContract(o.tokenContract, input.tokens, input.family);
    if (key === null || o.receivedBaseUnits === null) { unattributable++; continue; }
    if (!byContract.has(key)) continue; // 已不在本链登记表里的币:本轮不读它,也就不比它
    byContract.set(key, byContract.get(key)! + o.receivedBaseUnits);
  }
  for (const s of input.sweeps) {
    if (!isCountedSweep(s)) continue; // 验真没过的归集回报不扣 —— 它可能根本没发生
    if (s.createdAt.getTime() > cut) continue;
    const key = attributeContract(s.tokenContract, input.tokens, input.family);
    if (key === null) { unattributable++; continue; }
    if (!byContract.has(key)) continue;
    byContract.set(key, byContract.get(key)! - s.baseUnits);
  }
  return { byContract, unattributable };
}

/** 应有余额的截止时刻 = 读取时点 − 缓冲(缓冲从规则登记表 `candidateWindowMs('D04')` 读,纯层不另写常量)。 */
export function expectedCutoff(readAtMs: number, bufferMs: number): Date {
  return new Date(readAtMs - bufferMs);
}

export type BalanceVerdict =
  | { outcome: 'consistent' }
  /** 覆盖存疑:`diff = 实读 − 应有`(正 = 链上比我方记录多 → 漏记转入,由 D01 追;负 = 少 → 漏记转出,由 D03 追)。 */
  | { outcome: 'coverage_doubt'; diff: bigint };

export function balanceVerdict(actual: bigint, expected: bigint): BalanceVerdict {
  if (actual === expected) return { outcome: 'consistent' };
  return { outcome: 'coverage_doubt', diff: actual - expected };
}

/** 充值地址 × 代币要不要查冻结:实读余额 > 0 才查(没钱的地址冻结了也没有资产受影响)。国库地址一律查。 */
export function needsFreezeCheck(role: 'deposit' | 'treasury', actual: bigint | null): boolean {
  if (role === 'treasury') return true;
  return actual !== null && actual > 0n;
}

export function tokenFrozenDedupeKey(network: DepositNetwork, address: string, contract: string, family: 'EVM' | 'TRON'): string {
  return `D04:token_frozen:${network}:${addressKey(address, family)}:${contractKey(contract, family)}`;
}

export function observationFactKey(address: string, contract: string, family: 'EVM' | 'TRON'): string {
  return `${addressKey(address, family)}:${contractKey(contract, family)}`;
}

/** 冻结快照里的美分(向下取整,与入账同一份换算)。 */
export function frozenUsdCents(baseUnits: bigint, decimals: number): bigint {
  return usdCentsFromBaseUnits(baseUnits, decimals);
}

// ── 预算与轮转 ─────────────────────────────────────────────────────────────────

/** `YYYY-MM-DD` → 自 1970-01-01 起的天序号(轮转起点用;与时区无关,窗口日本身已按租户日界切好)。 */
export function windowDayIndex(windowDate: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(windowDate);
  if (!m) throw new BalanceScreenSpecError(`窗口日格式不对:${windowDate}`);
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000);
}

export interface ScreenRoundPlan {
  /** 本轮要读的充值地址(按轮转顺序)。 */
  selected: string[];
  /** 没轮到的充值地址个数(本轮这些地址的每个代币都计「核不了」)。 */
  skipped: number;
  /** 本轮从排序后第几个开始读(0 起)。 */
  startIndex: number;
  /** 本轮预算最多能读几个充值地址。 */
  addressCapacity: number;
}

/**
 * 预算与轮转(任务卡 §1 第 2 条「用完即停」+ 不许饿死)。
 *
 * **先按最坏成本预留,再切片**,所以一轮里绝不会读到一半才发现预算不够:
 *   · 预留 = 取块号 1 次(EVM)+ 国库地址 × 有冻结接口的币 × 2(冻结查询 + 被冻结时补读余额写快照);
 *   · 每个充值地址最坏成本 = 币数(余额)+ 有冻结接口的币数(余额 > 0 时查冻结);
 *   · 本轮容量 B = ⌊(预算 − 预留) / 每地址最坏成本⌋。
 * 地址按归一后的字典序排好,地址数 N ≤ B → 全读;否则从 `(天序号 × B) mod N` 开始往后取 B 个(绕回开头)。
 * **没轮到的下一轮从哪接上**:第 d 天读 [dB, dB+B),第 d+1 天读 [(d+1)B, (d+1)B+B) —— 正好接在今天的末尾,
 * N 不变时 ⌈N/B⌉ 天读完一遍。新地址插进来会让下标整体挪一点(最多让个别地址晚一轮),不会让任何地址永远轮不到。
 * 同一窗口重跑(人工重跑 / 熔断放行)算出的是同一段,结论可复现。
 */
export function planScreenRound(input: {
  depositAddresses: readonly string[];
  family: 'EVM' | 'TRON';
  tokenCount: number;
  freezeTokenCount: number;
  treasuryCount: number;
  budget: number;
  windowDate: string;
}): ScreenRoundPlan {
  const sorted = [...new Map(input.depositAddresses.map((a) => [addressKey(a, input.family), a])).entries()]
    .sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0))
    .map(([, a]) => a);
  const n = sorted.length;
  const reserved = (input.family === 'EVM' ? 1 : 0) + input.treasuryCount * input.freezeTokenCount * 2;
  const perAddress = Math.max(1, input.tokenCount + input.freezeTokenCount);
  const addressCapacity = Math.max(0, Math.floor((input.budget - reserved) / perAddress));
  if (n <= addressCapacity) return { selected: sorted, skipped: 0, startIndex: 0, addressCapacity };
  if (addressCapacity === 0) return { selected: [], skipped: n, startIndex: 0, addressCapacity };
  const startIndex = (windowDayIndex(input.windowDate) * addressCapacity) % n;
  const selected: string[] = [];
  for (let i = 0; i < addressCapacity; i++) selected.push(sorted[(startIndex + i) % n]);
  return { selected, skipped: n - addressCapacity, startIndex, addressCapacity };
}

// ── 本轮结论 ─────────────────────────────────────────────────────────────────────

export interface ScreenTallyInput {
  balanceConsistent: number;
  coverageDoubt: number;
  freezeClear: number;
  frozen: number;
  unresolvable: number;
  /** 冻结检查「不适用」的地址 × 代币(没有冻结接口的币),不计入四数,只报出来。 */
  notApplicable: number;
}

export interface ScreenTally {
  consistentCount: number;
  mismatchCount: number;
  unresolvableCount: number;
  pendingCount: number;
  expectedCount: number;
  scannedCount: number;
}

export function screenTally(i: ScreenTallyInput): ScreenTally {
  const scanned = i.balanceConsistent + i.coverageDoubt + i.freezeClear + i.frozen;
  return {
    consistentCount: i.balanceConsistent + i.freezeClear,
    mismatchCount: i.frozen,
    pendingCount: i.coverageDoubt,
    unresolvableCount: i.unresolvable,
    expectedCount: scanned + i.unresolvable,
    scannedCount: scanned,
  };
}

/** 覆盖率百分比(向下取整;应做为 0 时算 100)。 */
export function coveragePercent(scanned: number, expected: number): number {
  if (expected <= 0) return 100;
  return Math.floor((scanned * 100) / expected);
}

/** 有核不了的项时 `ReconRun.unresolvableReason` 的写法:「核不了(覆盖 N%)」+ 原因摘要。 */
export function screenUnresolvableReason(tally: ScreenTally, details: readonly string[]): string | null {
  if (tally.unresolvableCount === 0) return null;
  const pct = coveragePercent(tally.scannedCount, tally.expectedCount);
  return `核不了(覆盖 ${pct}%)${details.length ? `:${details.join(';')}` : ''}`;
}
