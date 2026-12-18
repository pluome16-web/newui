import 'server-only';
import { ethers } from 'ethers';
import { Prisma, type DepositNetwork, type Tenant, type ReconRunTrigger } from '@prisma/client';
import { prisma } from './prisma';
import { networkConfig, familyOf, isNetworkAllowed } from './networks';
import { tenantRpcUrl, tenantTronApiKey, treasuryAddressSet, liveNetworks } from './custody';
import { fundedDepositTargets } from './fundedAddresses';
import { defaultBalanceFetcher, type BalanceFetcher } from './solvency';
import { tronToHex20 } from './tronRead';
import { tronThrottle } from './tronRate';
import { reportTzOf } from './reportTz';
import { recordRun, recordObservation } from './reconEvidence';
import { tenantDayStr } from './reconEvidenceSpec';
import { candidateWindowMs } from './reconRuleRegistry';
import { openOrRecur, ReconExceptionConflictError } from './reconExceptions';
import { reconExceptionKind } from './reconExceptionSpec';
import { listPermissionHolders } from './permissionHolders';
import { sendToOperator } from './notifications';
import { fireAlert } from './opsAlert';
import type { OpsAlert } from './opsAlertSpec';
import { failureNoter, failureSummary, type SweepFailures } from './sweepFailures';
// 批量熔断与 D01 同一套纯函数(门槛、放行 / 已有未处理熔断的判法、熔断时四数改写),不另写一份。
import { CIRCUIT_BREAKER_THRESHOLD, circuitBreakerVerdict, roundTallyUnderBreaker, circuitBreakTriggersFor } from './cryptoReconSpec';
import {
  D04_READ_BUDGET, D04_EVM_MULTICALL_CHUNK, BALANCE_OF_SELECTOR, FREEZE_FN_SELECTOR, BalanceScreenSpecError,
  freezeCapabilityOf, addressKey, contractKey, decodeAbiBool, decodeAbiUint,
  expectedBalanceForAddress, expectedCutoff, balanceVerdict, needsFreezeCheck,
  tokenFrozenDedupeKey, observationFactKey, frozenUsdCents, planScreenRound,
  screenTally, coveragePercent, screenUnresolvableReason,
  type FreezeFn, type ScreenTally, type ScreenOrderRow, type ScreenSweepRow,
} from './cryptoBalanceScreenSpec';

/**
 * **加密地址余额筛查(D04)与代币冻结检查 · IO 层**(T8d,战役「对账优化」,D-517)。`server-only`。
 * 判定口径全在纯层 `cryptoBalanceScreenSpec.ts`;本文件只取数、落库、建单。
 *
 * ── 筛哪些地址 ───────────────────────────────────────────────────────────────────
 * 「真收到过钱的充值地址」(`fundedDepositTargets`,归集与偿付共用的唯一取数点)∪ 本租户国库地址
 * (`treasuryAddressSet`)。**从没入过账的充值地址不读** —— 它们由取数层的 7 天轮转覆盖(T7a D-486),
 * 全量读余额在 10 万日活规模下调用量不可接受。国库地址只做冻结检查、不算应有余额(出入太多种,由 D02 逐笔核)。
 *
 * ── 自己读余额,不借偿付那一轮的结果 ─────────────────────────────────────────────
 * 偿付(`solvency.ts`)每天也读这些地址,但它存的是折成美分的汇总、读的是最新块 —— 精度与时点都不够。
 * 这里**复用取余额函数**(`BalanceFetcher` / `defaultBalanceFetcher`,T8d 给它加了可选块号):TRON 逐个读、
 * 过进程内共享的节流闸;EVM 用 Multicall3 `aggregate3` 按块聚合(主网实测:同一批读,JSON-RPC 批量在免费
 * 节点上被拒「超过 3 个不许批」,Multicall3 一次 300 读照常成功 —— 且天然保证同一块,见
 * `verify/t8d/冻结接口实测.md`),聚合调用整块失败才逐个退回 `defaultBalanceFetcher({ blockTag })`。
 *
 * ── 出口 ────────────────────────────────────────────────────────────────────────
 * 余额不等**不建单**:只计「覆盖存疑」并写一条 `ReconObservation`(维度 `D04:<网络>`,
 * `factKey = <地址>:<代币合约>`)——地址本来就在取数层每日必扫集里(入过账 = 必扫),由逐笔层去追。
 * 只有发行方冻结建单(`token_frozen`,严重、不可自愈),dedupeKey `D04:token_frozen:<网络>:<地址>:<合约>`,
 * 次日仍冻结 = 复现(`seenCount` 累加),不重复建。**冻结资产在偿付里单列归 T13**:T13 读 OPEN 的
 * `token_frozen` 单快照里的 `frozenBalanceBaseUnits` / `frozenBalanceUsdCents`,本卡不改偿付。
 *
 * 不写分录、不改余额 / 订单 / 归集记录(对账体系一期铁律;`reconCircuitBreakActions.ts` 引用本文件,
 * 本文件因此落在 `test/reconExceptionImportGuard.test.ts` 的扫描闭包里)。
 * 第三方 key 在 RPC 地址与 TRON 请求头里 —— 本文件任何日志、观测、原因摘要都**不写报错原文**,只写计数。
 */

// ── 链上读取(可注入)─────────────────────────────────────────────────────────────

export type ReadResult<T> = { ok: true; value: T } | { ok: false };

export interface D04BalanceItem { address: string; tokenContract: string }
export interface D04FreezeItem extends D04BalanceItem { fn: FreezeFn }

/**
 * D04 的链上读取面。默认实现 {@link defaultD04Reader};E2E 注入桩,把「链上有多少钱 / 冻没冻」变成可控事实。
 * **返回数组必须与 `items` 等长、一一对应**;长度不对整批按失败算(不猜对应关系)。
 */
export interface D04ChainReader {
  /** EVM:定下这一轮读余额的块(最新块 − 确认数)与块时间。TRON 不调。 */
  pinBlock(args: { network: DepositNetwork; rpcUrl: string | null }): Promise<{ number: number; timestampMs: number }>;
  /** `blockTag` 只有 EVM 会传(TRON 恒为 null)。 */
  balances(args: { network: DepositNetwork; rpcUrl: string | null; tronApiKey: string | null; blockTag: number | null; items: D04BalanceItem[] }): Promise<ReadResult<bigint>[]>;
  frozen(args: { network: DepositNetwork; rpcUrl: string | null; tronApiKey: string | null; blockTag: number | null; items: D04FreezeItem[] }): Promise<ReadResult<boolean>[]>;
}

/** Multicall3:主网 / Arbitrum One / Arbitrum Sepolia 同一地址(主网只读实测过 `eth_getCode` 非空)。 */
const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
const MULTICALL3_IFACE = new ethers.Interface([
  'function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[] returnData)',
]);

const addrArg = (a: string) => a.toLowerCase().replace(/^0x/, '').padStart(64, '0');

async function evmAggregate(rpcUrl: string, blockTag: number | null, calls: { target: string; callData: string }[]): Promise<{ success: boolean; returnData: string }[]> {
  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const data = MULTICALL3_IFACE.encodeFunctionData('aggregate3', [calls.map((c) => ({ target: c.target, allowFailure: true, callData: c.callData }))]);
  const ret = await provider.call(blockTag === null ? { to: MULTICALL3, data } : { to: MULTICALL3, data, blockTag });
  const decoded = MULTICALL3_IFACE.decodeFunctionResult('aggregate3', ret)[0] as { success: boolean; returnData: string }[];
  if (decoded.length !== calls.length) throw new BalanceScreenSpecError('Multicall3 返回条数与请求不符');
  return decoded.map((r) => ({ success: r.success, returnData: r.returnData }));
}

function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

async function tronConstantBool(base: string, tronApiKey: string | null, contract: string, fn: FreezeFn, address: string): Promise<boolean> {
  const hex20 = tronToHex20(address);
  const c20 = tronToHex20(contract);
  if (!hex20 || !c20) throw new BalanceScreenSpecError('Tron 地址/合约无法解码');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (tronApiKey) headers['TRON-PRO-API-KEY'] = tronApiKey;
  await tronThrottle(); // 与偿付 / 扫链共用同一道进程内节流闸
  const res = await fetch(`${base}/wallet/triggerconstantcontract`, {
    method: 'POST', headers, signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({ owner_address: '41' + hex20, contract_address: '41' + c20, function_selector: fn, parameter: hex20.padStart(64, '0') }),
  });
  if (!res.ok) throw new BalanceScreenSpecError(`TronGrid HTTP ${res.status}`);
  const j = (await res.json()) as { constant_result?: string[] };
  // 主网实测:调不存在的函数 → `result.result = true` + `constant_result = [""]`。decodeAbiBool 只认 32 字节的 0/1,
  // 空串会抛错 → 记「核不了」,不会被当成「未冻结」。
  return decodeAbiBool(j.constant_result?.[0] ?? '');
}

/**
 * 默认读取实现。`fetchBalance` 就是偿付那一份取余额函数(可注入同一个桩):TRON 逐个读余额走它;
 * EVM 先走 Multicall3 聚合,整块失败才逐个退回它(带块号)。
 */
export function defaultD04Reader(fetchBalance: BalanceFetcher = defaultBalanceFetcher): D04ChainReader {
  return {
    async pinBlock({ network, rpcUrl }) {
      if (!rpcUrl) throw new BalanceScreenSpecError(`网络 ${network} 无 RPC`);
      const provider = new ethers.JsonRpcProvider(rpcUrl);
      const head = await provider.getBlockNumber();
      const n = Math.max(0, head - networkConfig(network).confirmations); // 读已确认的块,不读可能被重组掉的
      const block = await provider.getBlock(n);
      if (!block) throw new BalanceScreenSpecError(`网络 ${network} 取不到块 ${n}`);
      return { number: n, timestampMs: block.timestamp * 1000 };
    },
    async balances({ network, rpcUrl, tronApiKey, blockTag, items }) {
      const family = familyOf(network);
      if (family === 'TRON') {
        const out: ReadResult<bigint>[] = [];
        for (const it of items) {
          try { out.push({ ok: true, value: await fetchBalance({ network, tokenContract: it.tokenContract, address: it.address, rpcUrl, tronApiKey }) }); }
          catch { out.push({ ok: false }); }
        }
        return out;
      }
      if (!rpcUrl) return items.map(() => ({ ok: false as const }));
      const out: ReadResult<bigint>[] = [];
      for (const part of chunks(items, D04_EVM_MULTICALL_CHUNK)) {
        try {
          const rs = await evmAggregate(rpcUrl, blockTag, part.map((it) => ({ target: it.tokenContract, callData: BALANCE_OF_SELECTOR + addrArg(it.address) })));
          for (const r of rs) {
            try { out.push(r.success ? { ok: true, value: decodeAbiUint(r.returnData) } : { ok: false }); } catch { out.push({ ok: false }); }
          }
        } catch {
          for (const it of part) {
            try { out.push({ ok: true, value: await fetchBalance({ network, tokenContract: it.tokenContract, address: it.address, rpcUrl, tronApiKey, ...(blockTag === null ? {} : { blockTag }) }) }); }
            catch { out.push({ ok: false }); }
          }
        }
      }
      return out;
    },
    async frozen({ network, rpcUrl, tronApiKey, blockTag, items }) {
      const family = familyOf(network);
      if (family === 'TRON') {
        const base = networkConfig(network).rpcUrl || rpcUrl;
        const out: ReadResult<boolean>[] = [];
        for (const it of items) {
          try {
            if (!base) throw new BalanceScreenSpecError(`网络 ${network} 无 TronGrid 端点`);
            out.push({ ok: true, value: await tronConstantBool(base, tronApiKey, it.tokenContract, it.fn, it.address) });
          } catch { out.push({ ok: false }); }
        }
        return out;
      }
      if (!rpcUrl) return items.map(() => ({ ok: false as const }));
      const out: ReadResult<boolean>[] = [];
      for (const part of chunks(items, D04_EVM_MULTICALL_CHUNK)) {
        const calls = part.map((it) => ({ target: it.tokenContract, callData: FREEZE_FN_SELECTOR[it.fn] + addrArg(it.address) }));
        try {
          const rs = await evmAggregate(rpcUrl, blockTag, calls);
          for (const r of rs) {
            // revert(函数不存在 / 合约升级改了名)→ success=false → 核不了,**不当未冻结**。
            try { out.push(r.success ? { ok: true, value: decodeAbiBool(r.returnData) } : { ok: false }); } catch { out.push({ ok: false }); }
          }
        } catch {
          const provider = new ethers.JsonRpcProvider(rpcUrl);
          for (const c of calls) {
            try {
              const ret = await provider.call(blockTag === null ? { to: c.target, data: c.callData } : { to: c.target, data: c.callData, blockTag });
              out.push({ ok: true, value: decodeAbiBool(ret) });
            } catch { out.push({ ok: false }); }
          }
        }
      }
      return out;
    },
  };
}

async function safeRead<T>(n: number, run: () => Promise<ReadResult<T>[]>): Promise<ReadResult<T>[]> {
  try {
    const rs = await run();
    if (!Array.isArray(rs) || rs.length !== n) return Array.from({ length: n }, () => ({ ok: false as const }));
    return rs;
  } catch {
    return Array.from({ length: n }, () => ({ ok: false as const }));
  }
}

// ── 单窗口一轮 ────────────────────────────────────────────────────────────────────

export interface D04ItemResult {
  role: 'deposit' | 'treasury';
  address: string;
  tokenContract: string;
  symbol: string;
  /** 充值地址的余额比对结论;国库地址恒为 `n/a`。`not_read` = 预算没轮到。 */
  balance: 'consistent' | 'coverage_doubt' | 'unresolvable' | 'not_read' | 'n/a';
  actual: string | null;
  expected: string | null;
  freeze: 'frozen' | 'clear' | 'not_applicable' | 'failed' | 'unregistered' | 'skipped_zero' | 'not_checked';
}

export interface D04RunResult {
  status: 'complete' | 'partial' | 'circuit_broken';
  reason?: string;
  tally: ScreenTally;
  coveragePercent: number;
  builtExceptions: number;
  notApplicable: number;
  readsUsed: number;
  plan: { depositAddresses: number; selected: string[]; skipped: number; startIndex: number; addressCapacity: number };
  blockNumber: number | null;
  items: D04ItemResult[];
}

interface FrozenCandidate {
  role: 'deposit' | 'treasury'; address: string; tokenContract: string; symbol: string; decimals: number; fn: FreezeFn;
  balanceBaseUnits: bigint | null; dedupeKey: string;
}

async function fireD04CircuitBreakAlerts(tenant: Tenant, network: DepositNetwork, windowDate: string, candidateCount: number, opsAlertFn: (a: OpsAlert) => Promise<unknown>): Promise<void> {
  const holders = await listPermissionHolders(tenant.id, 'recon.manage');
  for (const h of holders) {
    await sendToOperator({
      tenantId: tenant.id, operatorId: h.id, senderLabel: '对账差错台',
      title: '批量熔断:地址余额筛查与冻结检查暂停建单',
      body: `${network} ${windowDate} 这一轮准备新建 ${candidateCount} 张「被发行方冻结」差错单,超过 ${CIRCUIT_BREAKER_THRESHOLD} 张的门槛,已暂停建单,请在差错台顶部横幅处理。`,
    });
  }
  await opsAlertFn({
    key: `crypto-recon-d04-breaker:${tenant.id}:${network}:${windowDate}`,
    severity: 'critical',
    title: '地址余额筛查与冻结检查批量熔断',
    detail: `租户 ${tenant.id} · ${network} · 窗口 ${windowDate} · 候选 ${candidateCount} 张,已暂停建单,去差错台处理。`,
  });
}

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}

/**
 * 建单 / 复现。两轮并发(定时轮撞上人工重跑)时,后到的那一轮会撞 `(tenantId, dedupeKey)` 唯一约束或
 * 乐观锁 —— 重试一次就会读到已存在的那一行、走「复现」分支。**只生效一次的保证是那条唯一约束**,
 * 这里的重试只是让输掉竞态的一方不被记成失败。
 */
async function openFrozenException(tenantId: string, windowDate: string, network: DepositNetwork, c: FrozenCandidate, blockNumber: number | null, readAt: string): Promise<boolean> {
  const cents = c.balanceBaseUnits === null ? null : frozenUsdCents(c.balanceBaseUnits, c.decimals);
  const input = {
    tenantId, source: 'SYSTEM' as const, dimension: 'D04', kind: reconExceptionKind('token_frozen'),
    dedupeKey: c.dedupeKey, actor: null, actorLabel: '系统(D04 地址余额筛查与冻结检查)',
    oursSnapshot: { role: c.role, address: c.address, tokenContract: c.tokenContract, symbol: c.symbol },
    // T13 读这两个数把冻结资产在偿付里单列(本卡不改偿付)。拿不到余额(国库地址补读失败)写 null,不写 0。
    theirsSnapshot: {
      network, role: c.role, address: c.address, tokenContract: c.tokenContract, symbol: c.symbol, freezeFn: c.fn,
      frozenBalanceBaseUnits: c.balanceBaseUnits === null ? null : c.balanceBaseUnits.toString(),
      frozenBalanceUsdCents: cents === null ? null : cents.toString(),
      blockNumber, readAt,
    },
    // 差额方向约定:负 = 平台损失(冻结的钱转不出去)。余额变了 → 「证据变了」,快照随之刷新。
    diffMinor: c.balanceBaseUnits === null ? null : -c.balanceBaseUnits,
    diffUsdCents: cents === null ? null : -cents,
    diffUnit: c.symbol,
    windowDay: windowDate,
  };
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await openOrRecur(input);
      return res.created;
    } catch (e) {
      if (attempt < 2 && (isUniqueViolation(e) || e instanceof ReconExceptionConflictError)) continue;
      throw e;
    }
  }
}

/** 同一个 EVM 地址在库里可能是小写或校验和写法(签名器回报 / 扫链各写各的),查询时几种写法都带上。 */
function addressVariants(address: string, family: 'EVM' | 'TRON'): string[] {
  if (family === 'TRON') return [address];
  const out = new Set([address, address.toLowerCase()]);
  try { out.add(ethers.getAddress(address.toLowerCase())); } catch { /* 不是合法 EVM 地址:只按原样查 */ }
  return [...out];
}

/**
 * 一个 (租户, 网络, 窗口) 的一轮筛查。定时任务、熔断放行 / 重跑都调它(同一窗口重跑读的是同一段轮转)。
 * `readBudget` / `reader` 只给测试与重跑用;生产不传 = 按链族常量预算 + 真实节点。
 */
export async function runD04ForTenantNetwork(
  tenant: Tenant, network: DepositNetwork, windowDate: string,
  opts: { trigger?: ReconRunTrigger; now?: Date; reader?: D04ChainReader; readBudget?: number; opsAlertFn?: (a: OpsAlert) => Promise<unknown> } = {},
): Promise<D04RunResult> {
  const family = familyOf(network);
  if (family !== 'EVM' && family !== 'TRON') throw new BalanceScreenSpecError(`${network} 不是地址余额筛查覆盖的链族`);
  const dimension = `D04:${network}`;
  const trigger = opts.trigger ?? 'SCHEDULED';
  const startedAt = opts.now ?? new Date();
  const reader = opts.reader ?? defaultD04Reader();
  const budget = opts.readBudget ?? D04_READ_BUDGET[family];
  const opsAlertFn = opts.opsAlertFn ?? fireAlert;
  const bufferMs = candidateWindowMs('D04'); // 只从规则登记表读
  const cfg = networkConfig(network);
  const tokens = cfg.tokens;
  const rpcUrl = tenantRpcUrl(tenant, network) ?? cfg.rpcUrl ?? null; // 与偿付同一个取法
  const tronApiKey = tenantTronApiKey(tenant);

  // ── 地址集 ────────────────────────────────────────────────────────────────────
  const treasuryRaw = treasuryAddressSet(tenant);
  const treasury = family === 'EVM' ? treasuryRaw.evm : treasuryRaw.tron;
  const treasuryKeys = new Set(treasury.map((a) => addressKey(a, family)));
  const funded = (await fundedDepositTargets(tenant.id)).filter((r) => r.network === network).map((r) => r.address);
  // 国库地址理论上不会同时是充值地址;真重了按国库算(不算应有余额),与偿付的去重同一方向。
  const deposits = funded.filter((a) => !treasuryKeys.has(addressKey(a, family)));

  const caps = tokens.map((t) => ({ token: t, cap: freezeCapabilityOf(network, t.contract, family) }));
  const freezeTokenCount = caps.filter((c) => c.cap.kind === 'fn').length;
  const plan = planScreenRound({ depositAddresses: deposits, family, tokenCount: tokens.length, freezeTokenCount, treasuryCount: treasury.length, budget, windowDate });

  const items: D04ItemResult[] = [];
  const details: string[] = [];
  /** 覆盖存疑的观测先攒着,判完一轮再写。每轮自己一份(并发两轮互不串)。 */
  const pendingObservations: { factKey: string; raw: Record<string, unknown> }[] = [];
  let readsUsed = 0;
  let balanceConsistent = 0, coverageDoubt = 0, freezeClear = 0, frozen = 0, unresolvable = 0, notApplicable = 0;

  // 预算没轮到的充值地址:每个代币各记一项「核不了」,下一轮按轮转接着读。
  if (plan.skipped > 0) {
    unresolvable += plan.skipped * tokens.length;
    const selectedKeys = new Set(plan.selected.map((a) => addressKey(a, family)));
    for (const a of deposits) {
      if (selectedKeys.has(addressKey(a, family))) continue;
      for (const t of tokens) items.push({ role: 'deposit', address: a, tokenContract: t.contract, symbol: t.symbol, balance: 'not_read', actual: null, expected: null, freeze: 'not_checked' });
    }
    details.push(`预算只够读 ${plan.addressCapacity}/${deposits.length} 个充值地址(本轮从第 ${plan.startIndex + 1} 个起),其余按轮转下一轮接着读`);
  }

  // ── EVM:先定块 ───────────────────────────────────────────────────────────────
  let pin: { number: number; timestampMs: number } | null = null;
  let pinFailed = false;
  if (family === 'EVM' && (plan.selected.length > 0 || treasury.length > 0)) {
    readsUsed++;
    try { pin = await reader.pinBlock({ network, rpcUrl }); } catch { pinFailed = true; }
  }
  const blockTag = pin ? pin.number : null;

  const frozenCandidates: FrozenCandidate[] = [];
  const freezeQueue: { role: 'deposit' | 'treasury'; item: D04ItemResult; fn: FreezeFn; decimals: number; actual: bigint | null }[] = [];

  if (pinFailed) {
    // 块号都取不到:这一轮读到的余额没有时点可对齐,整轮不读(不是当 0)。
    for (const a of plan.selected) for (const t of tokens) {
      unresolvable++;
      items.push({ role: 'deposit', address: a, tokenContract: t.contract, symbol: t.symbol, balance: 'unresolvable', actual: null, expected: null, freeze: 'not_checked' });
    }
    for (const a of treasury) for (const c of caps) {
      if (c.cap.kind === 'not_applicable') { notApplicable++; items.push({ role: 'treasury', address: a, tokenContract: c.token.contract, symbol: c.token.symbol, balance: 'n/a', actual: null, expected: null, freeze: 'not_applicable' }); continue; }
      unresolvable++;
      items.push({ role: 'treasury', address: a, tokenContract: c.token.contract, symbol: c.token.symbol, balance: 'n/a', actual: null, expected: null, freeze: c.cap.kind === 'unregistered' ? 'unregistered' : 'failed' });
    }
    details.push('取块号失败,本轮没读余额');
  } else {
    // ── 充值地址:我方记录(只取本轮要读的地址)─────────────────────────────────────
    const variants = [...new Set(plan.selected.flatMap((a) => addressVariants(a, family)))];
    const [orderRows, sweepRows] = variants.length === 0 ? [[], []] as const : await Promise.all([
      prisma.depositOrder.findMany({
        where: { tenantId: tenant.id, method: 'CRYPTO', network, status: { in: ['CREDITED', 'FAILED'] }, address: { in: variants } },
        select: { address: true, status: true, tokenContract: true, receivedBaseUnits: true, createdAt: true, metadata: true },
      }),
      // 全部状态都取,MISMATCH 的过滤在纯层(证伪打得到那一层)。
      prisma.sweepRecord.findMany({
        where: { tenantId: tenant.id, network, fromAddress: { in: variants } },
        select: { fromAddress: true, status: true, tokenContract: true, baseUnits: true, createdAt: true },
      }),
    ]);
    const ordersBy = new Map<string, ScreenOrderRow[]>();
    for (const o of orderRows) { if (!o.address) continue; const k = addressKey(o.address, family); ordersBy.set(k, [...(ordersBy.get(k) ?? []), o]); }
    const sweepsBy = new Map<string, ScreenSweepRow[]>();
    for (const s of sweepRows) { const k = addressKey(s.fromAddress, family); sweepsBy.set(k, [...(sweepsBy.get(k) ?? []), s]); }

    // EVM 一批按块读;TRON 逐地址读,每个地址用自己的读取时刻对齐(TRON 不能指定块)。
    const groups: { addresses: string[]; readAtMs: () => number }[] = family === 'EVM'
      ? [{ addresses: plan.selected, readAtMs: () => pin!.timestampMs }]
      : plan.selected.map((a) => ({ addresses: [a], readAtMs: () => Date.now() }));
    let balanceFailures = 0;
    let unattributableAddrs = 0;
    for (const g of groups) {
      if (g.addresses.length === 0) continue;
      const reqItems = g.addresses.flatMap((a) => tokens.map((t) => ({ address: a, tokenContract: t.contract })));
      const readAt = g.readAtMs();
      readsUsed += reqItems.length;
      const rs = await safeRead(reqItems.length, () => reader.balances({ network, rpcUrl, tronApiKey, blockTag, items: reqItems }));
      const cutoff = expectedCutoff(readAt, bufferMs);
      g.addresses.forEach((a, ai) => {
        const k = addressKey(a, family);
        const exp = expectedBalanceForAddress({ family, tokens: tokens.map((t) => t.contract), cutoff, orders: ordersBy.get(k) ?? [], sweeps: sweepsBy.get(k) ?? [] });
        if (exp.unattributable > 0) unattributableAddrs++;
        tokens.forEach((t, ti) => {
          const r = rs[ai * tokens.length + ti]; // reqItems 按「地址 × 代币」顺序铺开
          const item: D04ItemResult = { role: 'deposit', address: a, tokenContract: t.contract, symbol: t.symbol, balance: 'unresolvable', actual: null, expected: null, freeze: 'not_checked' };
          items.push(item);
          if (!r.ok) { unresolvable++; balanceFailures++; return; } // 取余额失败:核不了,**不当 0**
          item.actual = r.value.toString();
          if (exp.unattributable > 0) { unresolvable++; }
          else {
            const expected = exp.byContract.get(contractKey(t.contract, family)) ?? 0n;
            item.expected = expected.toString();
            const v = balanceVerdict(r.value, expected);
            if (v.outcome === 'consistent') { balanceConsistent++; item.balance = 'consistent'; }
            else {
              coverageDoubt++; item.balance = 'coverage_doubt';
              pendingObservations.push({
                factKey: observationFactKey(a, t.contract, family),
                raw: {
                  role: 'deposit', address: a, tokenContract: t.contract, symbol: t.symbol,
                  actualBaseUnits: r.value.toString(), expectedBaseUnits: expected.toString(), diffBaseUnits: v.diff.toString(),
                  blockNumber: blockTag, readAt: new Date(readAt).toISOString(), expectedCutoff: cutoff.toISOString(),
                },
              });
            }
          }
          // 冻结检查:实读余额 > 0 才查
          const cap = caps[ti].cap;
          if (!needsFreezeCheck('deposit', r.value)) { item.freeze = 'skipped_zero'; return; }
          if (cap.kind === 'not_applicable') { notApplicable++; item.freeze = 'not_applicable'; return; }
          if (cap.kind === 'unregistered') { unresolvable++; item.freeze = 'unregistered'; return; }
          freezeQueue.push({ role: 'deposit', item, fn: cap.fn, decimals: t.decimals, actual: r.value });
        });
      });
    }
    if (balanceFailures > 0) details.push(`取余额失败 ${balanceFailures} 项`);
    if (unattributableAddrs > 0) details.push(`${unattributableAddrs} 个地址有单据缺代币合约或原始金额,应有余额算不了`);

    // ── 国库地址:只查冻结 ───────────────────────────────────────────────────────
    for (const a of treasury) for (const c of caps) {
      const item: D04ItemResult = { role: 'treasury', address: a, tokenContract: c.token.contract, symbol: c.token.symbol, balance: 'n/a', actual: null, expected: null, freeze: 'not_checked' };
      items.push(item);
      if (c.cap.kind === 'not_applicable') { notApplicable++; item.freeze = 'not_applicable'; continue; }
      if (c.cap.kind === 'unregistered') { unresolvable++; item.freeze = 'unregistered'; continue; }
      freezeQueue.push({ role: 'treasury', item, fn: c.cap.fn, decimals: c.token.decimals, actual: null });
    }

    // ── 冻结查询 ────────────────────────────────────────────────────────────────
    if (freezeQueue.length > 0) {
      readsUsed += freezeQueue.length;
      const fr = await safeRead(freezeQueue.length, () => reader.frozen({
        network, rpcUrl, tronApiKey, blockTag, items: freezeQueue.map((q) => ({ address: q.item.address, tokenContract: q.item.tokenContract, fn: q.fn })),
      }));
      let freezeFailures = 0;
      freezeQueue.forEach((q, i) => {
        const r = fr[i];
        if (!r.ok) { unresolvable++; freezeFailures++; q.item.freeze = 'failed'; return; } // 查不了 ≠ 未冻结
        if (!r.value) { freezeClear++; q.item.freeze = 'clear'; return; }
        frozen++; q.item.freeze = 'frozen';
        frozenCandidates.push({
          role: q.role, address: q.item.address, tokenContract: q.item.tokenContract, symbol: q.item.symbol, decimals: q.decimals, fn: q.fn,
          balanceBaseUnits: q.actual, dedupeKey: tokenFrozenDedupeKey(network, q.item.address, q.item.tokenContract, family),
        });
      });
      if (freezeFailures > 0) details.push(`冻结查询失败 ${freezeFailures} 项`);
      // 被冻结的国库地址补读一次余额写进快照(失败写 null,不写 0)。
      const needBal = frozenCandidates.filter((c) => c.role === 'treasury');
      if (needBal.length > 0) {
        readsUsed += needBal.length;
        const br = await safeRead(needBal.length, () => reader.balances({ network, rpcUrl, tronApiKey, blockTag, items: needBal.map((c) => ({ address: c.address, tokenContract: c.tokenContract })) }));
        needBal.forEach((c, i) => { const r = br[i]; c.balanceBaseUnits = r.ok ? r.value : null; if (r.ok) { const it = items.find((x) => x.role === 'treasury' && x.address === c.address && x.tokenContract === c.tokenContract); if (it) it.actual = r.value.toString(); } });
      }
    }
  }

  // ── 覆盖存疑:写观测(不建单)────────────────────────────────────────────────────
  for (const o of pendingObservations) {
    await recordObservation({ tenantId: tenant.id, dimension, windowDate, sourceKind: 'SAME_SOURCE', factKey: o.factKey, raw: o.raw });
  }

  const normalTally = screenTally({ balanceConsistent, coverageDoubt, freezeClear, frozen, unresolvable, notApplicable });
  const finish = async (tally: ScreenTally, reason: string | null, status: D04RunResult['status'], built: number): Promise<D04RunResult> => {
    await recordRun({
      tenantId: tenant.id, dimension, windowDate, trigger, sourceKind: 'SAME_SOURCE',
      consistentCount: tally.consistentCount, mismatchCount: tally.mismatchCount,
      unresolvableCount: tally.unresolvableCount, pendingCount: tally.pendingCount,
      expectedCount: tally.expectedCount, scannedCount: tally.scannedCount,
      unresolvableReason: reason, startedAt, finishedAt: new Date(),
    });
    console.log(`crypto-recon-d04:${tenant.id}:${network}:${windowDate} 一致 ${tally.consistentCount} · 冻结 ${tally.mismatchCount}(新建 ${built})· 覆盖存疑 ${tally.pendingCount} · 核不了 ${tally.unresolvableCount} · 冻结不适用 ${notApplicable} · 读 ${readsUsed} 次${status === 'circuit_broken' ? ' · 熔断' : ''}`);
    return {
      status, reason: reason ?? undefined, tally, coveragePercent: coveragePercent(tally.scannedCount, tally.expectedCount),
      builtExceptions: built, notApplicable, readsUsed,
      plan: { depositAddresses: deposits.length, selected: plan.selected, skipped: plan.skipped, startIndex: plan.startIndex, addressCapacity: plan.addressCapacity },
      blockNumber: blockTag, items,
    };
  };

  // ── 批量熔断(与 D01 同一套判法)──────────────────────────────────────────────────
  const existingRows = frozenCandidates.length
    ? await prisma.reconException.findMany({ where: { tenantId: tenant.id, dedupeKey: { in: frozenCandidates.map((c) => c.dedupeKey) } }, select: { dedupeKey: true } })
    : [];
  const existing = new Set(existingRows.map((r) => r.dedupeKey));
  const candidateCount = frozenCandidates.filter((c) => !existing.has(c.dedupeKey)).length;
  const latestBreak = await prisma.reconCircuitBreak.findFirst({ where: { tenantId: tenant.id, dimension, windowDate, trigger: { in: circuitBreakTriggersFor(trigger) } }, orderBy: { createdAt: 'desc' } });
  const breaker = circuitBreakerVerdict({
    newExceptionCandidateCount: candidateCount, threshold: CIRCUIT_BREAKER_THRESHOLD,
    hasOpenBreak: latestBreak?.status === 'OPEN', releasedForThisWindow: latestBreak?.status === 'RELEASED',
  });
  if (breaker.breaker) {
    if (breaker.isNewBreach) {
      await prisma.reconCircuitBreak.create({ data: { tenantId: tenant.id, dimension, windowDate, trigger, candidateCount, threshold: CIRCUIT_BREAKER_THRESHOLD, status: 'OPEN' } });
      await fireD04CircuitBreakAlerts(tenant, network, windowDate, candidateCount, opsAlertFn);
    }
    const { tally, unresolvableReason } = roundTallyUnderBreaker(normalTally, breaker, candidateCount);
    return finish(tally, unresolvableReason, 'circuit_broken', 0);
  }

  let built = 0;
  const readAtIso = new Date(pin ? pin.timestampMs : Date.now()).toISOString();
  for (const c of frozenCandidates) {
    if (await openFrozenException(tenant.id, windowDate, network, c, blockTag, readAtIso)) built++;
  }
  const reason = screenUnresolvableReason(normalTally, details);
  return finish(normalTally, reason, normalTally.unresolvableCount > 0 ? 'partial' : 'complete', built);
}


// ── 调度本体 ────────────────────────────────────────────────────────────────────────

export interface CryptoBalanceScreenSweepEntry {
  tenantId: string; network: DepositNetwork; windowDate: string;
  status: D04RunResult['status'] | 'skipped_idempotent';
}

export interface CryptoBalanceScreenSweepSummary extends SweepFailures {
  ranAt: string;
  entries: CryptoBalanceScreenSweepEntry[];
}

/**
 * 每小时一轮、每天每 (租户, 网络) 只跑一次:按租户时区,日界 + 1 小时之后跑前一天的窗口
 * (`windowDate = 租户日(now − 25 小时)`);幂等键 (租户, `D04:<网络>`, 窗口, `SCHEDULED`),已有就跳过。
 * 与 `crypto-recon-d01` 分开:读余额的节奏与失败面和逐笔勾对不同,混在一个任务里一方拖垮另一方。
 * 网络 = 租户启用的链 ∪ 曾经收过钱的链(关链 = 暂停收钱,不是弃管存量,与偿付同一口径)。
 *
 * `onlyTenantIds`:**只 E2E 用**(L-189),不加会在共享测试库上扫到别的会话的租户。生产调用不传。
 */
export async function runCryptoBalanceScreenSweep(
  now = new Date(),
  opts: { onlyTenantIds?: string[]; reader?: D04ChainReader; readBudget?: number; opsAlertFn?: (a: OpsAlert) => Promise<unknown> } = {},
): Promise<CryptoBalanceScreenSweepSummary> {
  const entries: CryptoBalanceScreenSweepEntry[] = [];
  const fail = failureNoter();
  const tenants = await prisma.tenant.findMany({
    where: { status: 'ACTIVE', ...(opts.onlyTenantIds ? { id: { in: opts.onlyTenantIds } } : {}) },
  });
  for (const tenant of tenants) {
    try {
      const tzOffsetMin = await reportTzOf(tenant.id);
      const windowDate = tenantDayStr(new Date(now.getTime() - 25 * 3_600_000), tzOffsetMin);
      const fundedNets = (await fundedDepositTargets(tenant.id)).map((r) => r.network);
      const networks = [...new Set<DepositNetwork>([...liveNetworks(tenant), ...fundedNets])]
        .filter((n) => isNetworkAllowed(n) && (familyOf(n) === 'EVM' || familyOf(n) === 'TRON'));
      for (const network of networks) {
        try {
          const dimension = `D04:${network}`;
          const done = await prisma.reconRun.findFirst({ where: { tenantId: tenant.id, dimension, windowDate, trigger: 'SCHEDULED' }, select: { id: true } });
          if (done) { entries.push({ tenantId: tenant.id, network, windowDate, status: 'skipped_idempotent' }); continue; }
          const r = await runD04ForTenantNetwork(tenant, network, windowDate, { trigger: 'SCHEDULED', now, reader: opts.reader, readBudget: opts.readBudget, opsAlertFn: opts.opsAlertFn });
          entries.push({ tenantId: tenant.id, network, windowDate, status: r.status });
        } catch (e) {
          fail.noteItem(e); // 没写 ReconRun,下一个小时自然重试
        }
      }
    } catch (e) {
      fail.note(e);
    }
  }
  return { ranAt: now.toISOString(), entries, ...failureSummary(fail) };
}
