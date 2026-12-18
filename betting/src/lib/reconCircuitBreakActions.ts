import 'server-only';
import type { Tenant, DepositNetwork, ReconRunTrigger } from '@prisma/client';
import { prisma } from './prisma';
import { DomainError } from './domainError';
import { writeAudit } from './audit';
import {
  runD01ForTenantNetwork, runD02ForTenantNetwork, runD03ReverseForTenantNetwork, runCryptoRecheckRound,
  type CryptoReconDimensionPrefix,
} from './cryptoRecon';
import { isCryptoReconRoundTrigger, type CryptoReconRoundTrigger } from './cryptoReconSpec';
import { runChainEvidenceForTenantNetwork } from './chainEvidence';
import { runD05ForTenantChannel } from './fiatRecon';
import { isFiatReconRoundTrigger, type FiatReconRoundTrigger } from './fiatReconSpec';
import { runEvmChainEvidenceForTenantNetwork } from './chainEvidenceEvm';
import { networkConfig } from './networks';
import { circuitBreakDimensionPrefix } from './reconCircuitBreakSpec';
import { runD04ForTenantNetwork } from './cryptoBalanceScreen';

/**
 * 熔断记录 · 放行 / 重跑 · 服务层(T8a 第③段,战役「对账优化」)。
 *
 * ── 维度前缀 → 重跑函数的登记表(指挥官 2026-09-27 定)──────────────────────────
 * `ReconCircuitBreak` 这张表跨多张卡共用 —— 本卡只登记 `D01`(加密充值勾对);下一张卡 T8b
 * (出款反向核对 D02 · 归集反向核对 D03)会往 {@link RELEASE_FNS}/{@link RERUN_FNS} 里各加一条,
 * **不改这个文件其余部分、也不改调用方**(路由与页面只认"这个维度前缀有没有登记")。
 * **未登记的维度前缀,接口必须明确拒绝并说明**(`ReconCircuitBreakDimensionUnsupportedError`),
 * 不许静默把它当 D01 处理、也不许静默成功却什么都没做。
 *
 * ── 放行 vs 重跑,做的事不一样 ────────────────────────────────────────────────
 * **放行**只是告诉这一轮判定"这个窗口不看门槛,照常按候选数逐笔建单"——`cryptoRecon.ts` 的
 * `runD01ForTenantNetwork` 已经在读"这个窗口最近一条熔断记录的状态"(`RELEASED` 就把
 * `releasedForThisWindow: true` 交给纯层的 `circuitBreakerVerdict`),所以放行这里只需要
 * **立即触发一次该窗口的判定**,不用碰取数层。
 * **重跑**的前提是"怀疑数据源本身有问题",所以要先让取数层重新跑一轮该窗口——直调取数层
 * 单窗口函数(`runChainEvidenceForTenantNetwork` / `runEvmChainEvidenceForTenantNetwork`,
 * 按网络家族分派,与 `chainEvidence.ts#runChainEvidenceSweep` 同一分派写法)、
 * `trigger: 'MANUAL'`——这两个单窗口函数本身"不做幂等短路"(每次调用都独立跑一轮,
 * 幂等短路只在批量 sweep 入口),所以**直接调用就是绕过取数层"已有 ReconRun 就跳过"的写法**,
 * 不需要额外机制。取数刷新完再跑一遍 D01 判定,若候选仍超门槛,`runD01ForTenantNetwork`
 * 会按"这一轮没有 RELEASED/OPEN 记录、候选数重新算"走到新的一次熔断(新记录)。
 */

export class ReconCircuitBreakError extends DomainError {}
export class ReconCircuitBreakNotFoundError extends ReconCircuitBreakError {}
/** 并发点两次 / 已被处理过:条件更新 `updateMany` 命中 0 行时抛出,不静默成功。 */
export class ReconCircuitBreakConflictError extends ReconCircuitBreakError {}
/** 这个维度前缀还没有登记放行 / 重跑函数(见文件头注释)。 */
export class ReconCircuitBreakDimensionUnsupportedError extends ReconCircuitBreakError {}

export interface CircuitBreakJudgeResult { status: string; builtExceptions: number; }

// ── T8c:复核轮(RECHECK_T1 / RECHECK_T7)· T9c:回补轮(BACKFILL)熔断的放行 / 重跑 —— 按原轮次重判,
// 不许重跑成定时轮 ──────────────────────────────────────────────────────────────────────
// 复核轮与回补轮判定**只认本轮重新取到的事实**(`seenFactKeys` 只在内存里),所以放行与重跑都得先让取数层
// 按原轮次重新取一遍、再判这一个维度 —— 同一个 `runCryptoRecheckRound`,只跑熔断的那个维度。
// 放行与重跑的差别仍在熔断记录的状态位(判定读到 RELEASED 就不看门槛;RERUN 按候选数重新评估),
// 与定时轮同一个语义。定时轮 / 人工重跑那条熔断(trigger = SCHEDULED / MANUAL)走下面 T8a/T8b 原函数,一字不改。
// 分派判据 `isCryptoReconRoundTrigger`(T9c 起含 BACKFILL)与熔断分组 `circuitBreakTriggersFor` 是同一个判据。
async function judgeRecheckWindow(
  prefix: CryptoReconDimensionPrefix, tenant: Tenant, dimension: string, windowDate: string, trigger: CryptoReconRoundTrigger,
): Promise<CircuitBreakJudgeResult> {
  const network = dimension.slice(`${prefix}:`.length) as DepositNetwork;
  const round = await runCryptoRecheckRound(tenant, network, windowDate, trigger, { dims: [prefix] });
  if (round.errors.length > 0) throw round.errors[0].error;
  const r = round.results[prefix]!;
  return { status: r.status, builtExceptions: r.builtExceptions };
}

async function rerunD01Window(tenant: Tenant, dimension: string, windowDate: string, trigger: ReconRunTrigger): Promise<CircuitBreakJudgeResult> {
  if (isCryptoReconRoundTrigger(trigger)) return judgeRecheckWindow('D01', tenant, dimension, windowDate, trigger);
  const network = dimension.slice('D01:'.length) as DepositNetwork;
  const family = networkConfig(network).family;
  if (family === 'TRON') await runChainEvidenceForTenantNetwork(tenant, network, windowDate, { trigger: 'MANUAL' });
  else if (family === 'EVM') await runEvmChainEvidenceForTenantNetwork(tenant, network, windowDate, { trigger: 'MANUAL' });
  const r = await runD01ForTenantNetwork(tenant, network, windowDate, { trigger: 'MANUAL' });
  return { status: r.status, builtExceptions: r.builtExceptions };
}

async function releaseD01Window(tenant: Tenant, dimension: string, windowDate: string, trigger: ReconRunTrigger): Promise<CircuitBreakJudgeResult> {
  if (isCryptoReconRoundTrigger(trigger)) return judgeRecheckWindow('D01', tenant, dimension, windowDate, trigger);
  const network = dimension.slice('D01:'.length) as DepositNetwork;
  const r = await runD01ForTenantNetwork(tenant, network, windowDate, { trigger: 'MANUAL' });
  return { status: r.status, builtExceptions: r.builtExceptions };
}

// ── T8b:D02(出款正反向核对)· D03(归集反向核对)的放行 / 重跑,同一套写法 ────────
// 重跑同样先刷取数层(D02/D03 读的是同一份 `CHAIN:<network>` 观测流),再重新跑一轮
// 该维度自己的判定;放行只是让这一轮不看门槛(判定纯层已经在读熔断记录状态)。
// 只加这两个函数与下面登记表的两条键,不改 D01 的任何函数、不改本文件其余逻辑(D-513 第7条)。

async function rerunD02Window(tenant: Tenant, dimension: string, windowDate: string, trigger: ReconRunTrigger): Promise<CircuitBreakJudgeResult> {
  if (isCryptoReconRoundTrigger(trigger)) return judgeRecheckWindow('D02', tenant, dimension, windowDate, trigger);
  const network = dimension.slice('D02:'.length) as DepositNetwork;
  const family = networkConfig(network).family;
  if (family === 'TRON') await runChainEvidenceForTenantNetwork(tenant, network, windowDate, { trigger: 'MANUAL' });
  else if (family === 'EVM') await runEvmChainEvidenceForTenantNetwork(tenant, network, windowDate, { trigger: 'MANUAL' });
  const r = await runD02ForTenantNetwork(tenant, network, windowDate, { trigger: 'MANUAL' });
  return { status: r.status, builtExceptions: r.builtExceptions };
}

async function releaseD02Window(tenant: Tenant, dimension: string, windowDate: string, trigger: ReconRunTrigger): Promise<CircuitBreakJudgeResult> {
  if (isCryptoReconRoundTrigger(trigger)) return judgeRecheckWindow('D02', tenant, dimension, windowDate, trigger);
  const network = dimension.slice('D02:'.length) as DepositNetwork;
  const r = await runD02ForTenantNetwork(tenant, network, windowDate, { trigger: 'MANUAL' });
  return { status: r.status, builtExceptions: r.builtExceptions };
}

async function rerunD03Window(tenant: Tenant, dimension: string, windowDate: string, trigger: ReconRunTrigger): Promise<CircuitBreakJudgeResult> {
  if (isCryptoReconRoundTrigger(trigger)) return judgeRecheckWindow('D03', tenant, dimension, windowDate, trigger);
  const network = dimension.slice('D03:'.length) as DepositNetwork;
  const family = networkConfig(network).family;
  if (family === 'TRON') await runChainEvidenceForTenantNetwork(tenant, network, windowDate, { trigger: 'MANUAL' });
  else if (family === 'EVM') await runEvmChainEvidenceForTenantNetwork(tenant, network, windowDate, { trigger: 'MANUAL' });
  const r = await runD03ReverseForTenantNetwork(tenant, network, windowDate, { trigger: 'MANUAL' });
  return { status: r.status, builtExceptions: r.builtExceptions };
}

async function releaseD03Window(tenant: Tenant, dimension: string, windowDate: string, trigger: ReconRunTrigger): Promise<CircuitBreakJudgeResult> {
  if (isCryptoReconRoundTrigger(trigger)) return judgeRecheckWindow('D03', tenant, dimension, windowDate, trigger);
  const network = dimension.slice('D03:'.length) as DepositNetwork;
  const r = await runD03ReverseForTenantNetwork(tenant, network, windowDate, { trigger: 'MANUAL' });
  return { status: r.status, builtExceptions: r.builtExceptions };
}

// ── T10a:D05(法币逐笔复核)的放行 / 重跑 ─────────────────────────────────────────
// D05 的熔断记录按 trigger 分(T+1 / T+7 / 月末 / T9c 起的历史回补各自一条,幂等键含 trigger),所以放行 / 重跑要
// **沿用那条记录自己的 trigger** 重判,不许重跑成别的轮次。维度 = `D05:<通道>`。
// 回补轮(BACKFILL)不论放行还是重跑都重新查单(`fiatForceRequery`,在 `runD05ForTenantChannel` 里判)。
// 放行 = 用已存的查单存证重判、不看门槛;重跑 = 不复用存证、预算内重新查一遍再判(怀疑对方数据本身有问题)。
// 只加这两个函数与登记表的两条键,不改本文件其余逻辑。

async function d05TriggerOf(tenant: Tenant, dimension: string, windowDate: string): Promise<FiatReconRoundTrigger> {
  const row = await prisma.reconCircuitBreak.findFirst({
    where: { tenantId: tenant.id, dimension, windowDate, status: { in: ['RELEASED', 'RERUN'] } },
    orderBy: { decidedAt: 'desc' }, select: { trigger: true },
  });
  const t = row?.trigger;
  if (!isFiatReconRoundTrigger(t)) {
    throw new ReconCircuitBreakError(`${circuitBreakDimensionPrefix(dimension)} 熔断记录的复核轮次「${t ?? '(空)'}」认不出,不能放行 / 重跑`);
  }
  return t;
}

async function releaseD05Window(tenant: Tenant, dimension: string, windowDate: string): Promise<CircuitBreakJudgeResult> {
  const trigger = await d05TriggerOf(tenant, dimension, windowDate);
  const r = await runD05ForTenantChannel(tenant, dimension.slice('D05:'.length), windowDate, trigger);
  return { status: r.status, builtExceptions: r.builtExceptions };
}

async function rerunD05Window(tenant: Tenant, dimension: string, windowDate: string): Promise<CircuitBreakJudgeResult> {
  const trigger = await d05TriggerOf(tenant, dimension, windowDate);
  const r = await runD05ForTenantChannel(tenant, dimension.slice('D05:'.length), windowDate, trigger, { forceRequery: true });
  return { status: r.status, builtExceptions: r.builtExceptions };
}

// ── T10d:D21(法币费率核对)的放行 / 重跑 ─────────────────────────────────────────
// D21 挂在 D05 同一轮(不另查单),熔断记录同样按 trigger 分,维度 = `D21:<通道>`。所以**放行 / 重跑 = 按那条
// 记录自己的 trigger 重新跑一遍 D05 这一轮**(D21 段在里面照读自己那条熔断记录的状态):放行用已存的查单存证重判、
// 不看门槛;重跑不复用存证、预算内重新查一遍(怀疑对方数据本身有问题)。返回的是 D21 段自己的结论。
// 只加这两个函数与登记表的两条键,不改本文件其余逻辑。

async function releaseD21Window(tenant: Tenant, dimension: string, windowDate: string): Promise<CircuitBreakJudgeResult> {
  const trigger = await d05TriggerOf(tenant, dimension, windowDate);
  const r = await runD05ForTenantChannel(tenant, dimension.slice('D21:'.length), windowDate, trigger);
  return { status: r.d21.status, builtExceptions: r.d21.builtExceptions };
}

async function rerunD21Window(tenant: Tenant, dimension: string, windowDate: string): Promise<CircuitBreakJudgeResult> {
  const trigger = await d05TriggerOf(tenant, dimension, windowDate);
  const r = await runD05ForTenantChannel(tenant, dimension.slice('D21:'.length), windowDate, trigger, { forceRequery: true });
  return { status: r.d21.status, builtExceptions: r.d21.builtExceptions };
}

// ── T8d:D04(地址余额筛查与冻结检查)的放行 / 重跑 ─────────────────────────────────────
// D04 自己读链(不读取数层的观测),所以没有「先刷取数层」这一步:**放行** = 立即按 `MANUAL` 重判这个窗口
// (判定读到 RELEASED 就不看门槛,逐张建 `token_frozen`);**重跑** = 同样重新读一遍余额与冻结状态再判
// (RERUN 按候选数重新评估,超了再开一条新熔断记录)。两者的差别只在熔断记录的状态位,与 D01 同一语义。
// D04 没有 T+1 / T+7 复核轮,熔断记录的 trigger 只会是 SCHEDULED / MANUAL。只加这两个函数与登记表的两条键。

async function releaseD04Window(tenant: Tenant, dimension: string, windowDate: string): Promise<CircuitBreakJudgeResult> {
  const r = await runD04ForTenantNetwork(tenant, dimension.slice('D04:'.length) as DepositNetwork, windowDate, { trigger: 'MANUAL' });
  return { status: r.status, builtExceptions: r.builtExceptions };
}

async function rerunD04Window(tenant: Tenant, dimension: string, windowDate: string): Promise<CircuitBreakJudgeResult> {
  const r = await runD04ForTenantNetwork(tenant, dimension.slice('D04:'.length) as DepositNetwork, windowDate, { trigger: 'MANUAL' });
  return { status: r.status, builtExceptions: r.builtExceptions };
}

/** 第 4 个参数是这条熔断记录自己的 `trigger`(T8c 起透传):复核轮熔断要按原轮次重判。D05 自己按记录再查一次,不读它。 */
type JudgeFn = (tenant: Tenant, dimension: string, windowDate: string, trigger: ReconRunTrigger) => Promise<CircuitBreakJudgeResult>;

/** 维度前缀 → 放行执行函数。 */
const RELEASE_FNS: Record<string, JudgeFn> = { D01: releaseD01Window, D02: releaseD02Window, D03: releaseD03Window, D04: releaseD04Window, D05: releaseD05Window, D21: releaseD21Window };
/** 维度前缀 → 重跑执行函数。 */
const RERUN_FNS: Record<string, JudgeFn> = { D01: rerunD01Window, D02: rerunD02Window, D03: rerunD03Window, D04: rerunD04Window, D05: rerunD05Window, D21: rerunD21Window };

export interface CircuitBreakActionArgs {
  tenantId: string; id: string; action: 'release' | 'rerun'; actor: string; actorLabel: string;
}

export interface CircuitBreakActionResult {
  id: string; status: 'RELEASED' | 'RERUN'; judge: CircuitBreakJudgeResult | null; judgeError?: string;
}

/**
 * 放行 / 重跑的唯一入口。**原子占用靠条件更新,不先读后写**:先确认维度前缀有登记的执行函数
 * (未登记 → 明确拒绝,记录状态不变、不写审计),再用 `updateMany({ where: { status: 'OPEN' } })`
 * 一次定输赢——两轮并发点同一条记录,只有一个的 `count` 会是 1,另一个 `count === 0` 直接
 * 抛 `ReconCircuitBreakConflictError`,不会出现"两边都读到 OPEN、都写成功"的竞态。
 * 审计写在原子占用成功之后;判定立即触发一次(失败留给下一轮,不回滚已写的状态位与审计)。
 */
export async function decideCircuitBreak(args: CircuitBreakActionArgs): Promise<CircuitBreakActionResult> {
  const row = await prisma.reconCircuitBreak.findFirst({ where: { id: args.id, tenantId: args.tenantId } });
  if (!row) throw new ReconCircuitBreakNotFoundError('熔断记录不存在');

  const prefix = circuitBreakDimensionPrefix(row.dimension);
  const fns = args.action === 'release' ? RELEASE_FNS : RERUN_FNS;
  const fn = fns[prefix];
  if (!fn) {
    throw new ReconCircuitBreakDimensionUnsupportedError(
      `「${prefix}」这个维度还没有接入${args.action === 'release' ? '放行' : '重跑'},暂时不能操作`,
    );
  }

  const nextStatus: 'RELEASED' | 'RERUN' = args.action === 'release' ? 'RELEASED' : 'RERUN';
  const claimed = await prisma.reconCircuitBreak.updateMany({
    where: { id: args.id, tenantId: args.tenantId, status: 'OPEN' },
    data: { status: nextStatus, decidedBy: args.actor, decidedAt: new Date() },
  });
  if (claimed.count === 0) throw new ReconCircuitBreakConflictError('这条熔断记录已被处理过(放行或重跑),不能重复操作');

  await writeAudit({
    tenantId: args.tenantId, actorLabel: args.actorLabel,
    action: args.action === 'release' ? 'recon.circuitBreak.release' : 'recon.circuitBreak.rerun',
    targetType: 'ReconCircuitBreak', targetId: args.id,
    metadata: { dimension: row.dimension, windowDate: row.windowDate, candidateCount: row.candidateCount },
  });

  const tenant = await prisma.tenant.findUnique({ where: { id: args.tenantId } });
  if (!tenant) return { id: args.id, status: nextStatus, judge: null, judgeError: '租户不存在,未触发判定' };
  try {
    const judge = await fn(tenant, row.dimension, row.windowDate, row.trigger);
    return { id: args.id, status: nextStatus, judge };
  } catch (e) {
    // 判定失败留给下一轮(任务卡明文):不回滚状态位与审计,只把失败原因带回去给页面看。
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[recon-circuit-break] ${args.action} 后立即判定失败,留给下一轮:id=${args.id}`, e);
    return { id: args.id, status: nextStatus, judge: null, judgeError: msg };
  }
}

/** 本租户全部 `OPEN` 熔断记录,给横幅用。 */
export async function listOpenCircuitBreaks(tenantId: string) {
  return prisma.reconCircuitBreak.findMany({ where: { tenantId, status: 'OPEN' }, orderBy: { createdAt: 'asc' } });
}
