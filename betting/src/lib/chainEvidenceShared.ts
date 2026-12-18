import 'server-only';
import type { DepositNetwork } from '@prisma/client';
import { prisma } from './prisma';
import { addrKey } from './payoutChainCheck';
import { candidateWindowMs } from './reconRuleRegistry';
import {
  evidenceScanPlan, evidenceScanPlanRecord,
  type EvidenceScanPlan, type EvidenceScanPlanRecord, type EvidenceScanCapacityDetail, type ScanPlanAddress,
} from './chainEvidenceSpec';

/**
 * **链上独立取数 · TRON/EVM 共用的小型 IO 件**(战役「对账优化」T7e)。
 *
 * 存在的唯一理由是**打破循环 import**:`chainEvidence.ts`(TRON)与 `chainEvidenceEvm.ts`
 * (EVM)都要用「入过账的地址怎么查」与「一轮跑完返回什么形状」,而 `chainEvidence.ts` 的
 * `runChainEvidenceSweep` 又要调用 `chainEvidenceEvm.ts` 的函数来分发 EVM 家族——
 * 两个大文件互相 import 会成环。这个文件只被它们两个 import,不反过来 import 它们。
 *
 * `server-only`,文件名匹配 `test/reconExceptionImportGuard.test.ts` 的
 * `chainEvidence.*\.ts` 入口正则,同样不许(哪怕间接)import 记账执行层 / 扫链本体。
 * (T7c 起多 import 两个:`payoutChainCheck.addrKey` —— 守卫名单里具名豁免、无 prisma 读写,
 * D02/D03 已在用;`reconRuleRegistry.candidateWindowMs` —— 无 IO 的规则登记表。)
 */

/**
 * 本轮选址的摘要(T7c):运营从调度快照 / 结果里看得到「今天只扫了哪一部分」。
 * T9b 起**同一份**原样落进 `CHAIN:<网络>` 那一行 `ReconRun.scanPlan`(加本轮容量与它的来源数值,形状见
 * `chainEvidenceSpec.EvidenceScanPlanRecord`)—— 结果里带的与库里存的是同一个对象,不各拼一份。
 */
export type ChainEvidenceScanPlanSummary = EvidenceScanPlanRecord;

export interface ChainEvidenceRunResult {
  status: 'complete' | 'unresolvable';
  reason?: string;
  expected: number;
  scanned: number;
  written: number;
  /**
   * **本轮实际从数据源取到的事实键**(去重,含同源与第三方两路;T8c,D-514 ②)。
   * 观测表按「内容不变不写新行」存,一笔从链上消失的交易旧观测仍在库里 —— 复核轮勾对
   * 只认这个集合里的观测,才抓得到重组。只在内存里,不落库(接受的代价见 `docs/flows-recon.md`)。
   * 早退分支(没节点 / 地址集不完整 / 没有要扫的地址)一次都没取,恒为空数组。
   */
  seenFactKeys: string[];
  /** 本轮选址摘要(T7c)。早退分支(没节点 / 地址集不完整)还没算计划,为 `undefined`。 */
  scanPlan?: ChainEvidenceScanPlanSummary;
}

/**
 * 「入过账的地址」及其**首次入账时刻**(D-489 取法,T7c 起多带时刻):直接查 `DepositOrder`
 * (不 import `deposits.ts`,只用 prisma 查表本身),按**本链族**(同一 derivation 下的全部网络)
 * 状态为 `CREDITED` 的订单按地址分组。键 = 订单上的原样地址,与改前 `creditedDepositAddresses`
 * 的去重结果**同一个集合**(同一个 where、按同一列去重)—— 全扫模式只用键,与改前逐字相同;
 * 选址模式按时刻截(见 `chainEvidenceSpec.evidenceScanPlan` 的「可复现」)。
 * 时刻取该地址最早的 `creditedAt`;只有老行缺 `creditedAt` 时退回最早的 `createdAt`。
 */
export async function creditedFirstAtByAddress(tenantId: string, familyNetworks: DepositNetwork[]): Promise<Map<string, Date>> {
  const rows = await prisma.depositOrder.groupBy({
    by: ['address'],
    where: { tenantId, network: { in: familyNetworks }, status: 'CREDITED', address: { not: null } },
    _min: { creditedAt: true, createdAt: true },
  });
  const out = new Map<string, Date>();
  for (const r of rows) {
    if (!r.address) continue;
    out.set(r.address, r._min.creditedAt ?? r._min.createdAt ?? new Date(0));
  }
  return out;
}

/**
 * 窗口内「有动账」的地址(T7c,D-555 第 4 条):`[from, to)` 内**创建**的充值单地址(任意状态,有地址即算)
 * ∪ 同一时间窗内归集记录的源地址。都按租户作用域、限本链族网络;原样返回(可能大小写混写 / 可能不是
 * 本族已建档的地址 —— 由纯层按本族地址表过滤)。出款不另取:付款方就是金库,已在计划里。
 */
export async function activeAddressesInWindow(tenantId: string, familyNetworks: DepositNetwork[], from: Date, to: Date): Promise<string[]> {
  const [orders, sweeps] = await Promise.all([
    prisma.depositOrder.findMany({
      where: { tenantId, network: { in: familyNetworks }, address: { not: null }, createdAt: { gte: from, lt: to } },
      select: { address: true },
      distinct: ['address'],
    }),
    prisma.sweepRecord.findMany({
      where: { tenantId, network: { in: familyNetworks }, createdAt: { gte: from, lt: to } },
      select: { fromAddress: true },
      distinct: ['fromAddress'],
    }),
  ]);
  return [...orders.map((o) => o.address).filter((a): a is string => !!a), ...sweeps.map((s) => s.fromAddress)];
}

/**
 * 一个 (租户, 网络, 窗口) 的本轮扫描计划(T7c)。TRON 与 EVM 两处调用点共用,同源与第三方共用同一个计划。
 * 截点 = 窗口止 + D01 候选缓冲(与 D01 取候选订单同一个时间窗,`cryptoRecon.ts` 同样只从登记表读)。
 * `dayIndex` 取法与改前一致(`Math.floor(窗口止毫秒 / 86400000)`)。
 */
export async function resolveEvidenceScanPlan(args: {
  tenantId: string;
  network: DepositNetwork;
  familyNetworks: DepositNetwork[];
  addresses: readonly ScanPlanAddress[];
  treasury: readonly string[];
  windowStart: Date;
  windowEnd: Date;
  capacity: number;
}): Promise<EvidenceScanPlan> {
  const cutoff = new Date(args.windowEnd.getTime() + candidateWindowMs('D01'));
  const [creditedFirstAt, activeInWindow] = await Promise.all([
    creditedFirstAtByAddress(args.tenantId, args.familyNetworks),
    activeAddressesInWindow(args.tenantId, args.familyNetworks, args.windowStart, cutoff),
  ]);
  return evidenceScanPlan({
    addresses: args.addresses,
    treasury: args.treasury,
    creditedFirstAt,
    activeInWindow,
    dayIndex: Math.floor(args.windowEnd.getTime() / 86_400_000),
    capacity: args.capacity,
    cutoff,
    // TRON 解码成 hex20(不转小写);格式非法的(解不出来)退回原样字符串,各算各的,不与别的地址合并。
    keyOf: (a) => addrKey(args.network, a) ?? a,
  });
}

/** 结果里带的、落库的选址摘要(去掉 `toScan` 地址清单本身,加上本轮容量)。 */
export function scanPlanSummaryOf(plan: EvidenceScanPlan, capacity: EvidenceScanCapacityDetail): ChainEvidenceScanPlanSummary {
  return evidenceScanPlanRecord(plan, capacity);
}
