import 'server-only';
import type { Tenant, DepositNetwork } from '@prisma/client';
import { prisma } from './prisma';
import { treasuryAddressSet, tenantRpcUrl, tenantTronApiKey, liveNetworks } from './custody';
import { networkConfig, familyOf } from './networks';
// **只 import 取数函数**(T29 §5「不碰」:solvency.ts 改动要停下报告)——
// 默认取数与可注入类型都来自那边,理由与偿付能力核对同一条:真实取数打外网,
// E2E 要能用桩把「链上有多少钱」变成可控事实。
import { defaultNativeBalanceFetcher, type NativeBalanceFetcher } from './solvency';
import { fuelLevel, type FuelLevel } from './payoutRetrySpec';

/**
 * 「资金监控」页 · 燃料水位(T29,战役「对账优化」)。**IO 编排层**,判定本身在
 * `payoutRetrySpec.fuelLevel`(无 IO,可单测)。取数失败绝不当 0 —— 由那个纯函数保证。
 */

/** 预计笔数按近 7 日日均算(D-516 方案 A)。 */
const LOOKBACK_DAYS = 7;

export interface FuelRow {
  network: DepositNetwork;
  label: string;
  /** 展示层换算小数位要用(EVM 18 / TRON 6)—— 带出去,前端不必自己猜网络名。 */
  family: 'EVM' | 'TRON';
  level: FuelLevel;
  /** 当前 QUEUED 笔数(与红档判定同一口径)。 */
  queuedCount: number;
  /** 未来 24 小时预计出款 + 归集笔数(近 7 日日均)。 */
  predictedTxCount24h: number;
  /** 金库原生币余额(最小单位,字符串避免 BigInt 直接进 JSON);null = 本轮没查到或没有已知金库地址。 */
  nativeBalance: string | null;
}

/**
 * 一个租户、逐链算燃料水位。范围 = 该租户**启用的链** ∪ **当前有 QUEUED 待打款的链**
 * (链被临时停用但队列里还压着单子时,燃料水位不该跟着消失 —— 那正是最该被看见的一档)。
 */
export async function checkFuelLevels(
  tenant: Tenant,
  fetchNative: NativeBalanceFetcher = defaultNativeBalanceFetcher,
  now = new Date(),
): Promise<FuelRow[]> {
  const since = new Date(now.getTime() - LOOKBACK_DAYS * 24 * 3_600_000);
  const [queued, payout7d, sweep7d] = await Promise.all([
    prisma.transaction.groupBy({
      by: ['network'],
      where: { tenantId: tenant.id, type: 'WITHDRAWAL', payoutStatus: 'QUEUED', network: { not: null } },
      _count: { _all: true },
    }),
    // 出款笔数:真广播过的(SENT/CONFIRMED)才算「花过一次燃料」,QUEUED 还没发,不计入历史样本。
    prisma.transaction.groupBy({
      by: ['network'],
      where: { tenantId: tenant.id, type: 'WITHDRAWAL', network: { not: null }, payoutStatus: { in: ['SENT', 'CONFIRMED'] }, updatedAt: { gte: since } },
      _count: { _all: true },
    }),
    prisma.sweepRecord.groupBy({
      by: ['network'],
      where: { tenantId: tenant.id, createdAt: { gte: since } },
      _count: { _all: true },
    }),
  ]);
  const countOf = (rows: { network: DepositNetwork | null; _count: { _all: number } }[], n: DepositNetwork) =>
    rows.find((r) => r.network === n)?._count._all ?? 0;

  const networks = [...new Set<DepositNetwork>([
    ...liveNetworks(tenant),
    ...queued.map((r) => r.network as DepositNetwork),
  ])];
  const addrs = treasuryAddressSet(tenant);
  const tronApiKey = tenantTronApiKey(tenant);

  const rows: FuelRow[] = [];
  for (const network of networks) {
    const cfg = networkConfig(network);
    const family = familyOf(network);
    const treasury = family === 'EVM' ? addrs.evm : addrs.tron;
    const queuedCount = countOf(queued, network);
    const predictedTxCount24h = (countOf(payout7d, network) + countOf(sweep7d, network)) / LOOKBACK_DAYS;
    if (treasury.length === 0) {
      // 没有已知金库地址 —— 查不了,不当 0。
      rows.push({ network, label: cfg.label, family, level: 'unknown', queuedCount, predictedTxCount24h, nativeBalance: null });
      continue;
    }
    const rpcUrl = tenantRpcUrl(tenant, network) ?? cfg.rpcUrl ?? null;
    try {
      let native = 0n;
      for (const a of treasury) native += await fetchNative({ network, address: a, rpcUrl, tronApiKey });
      rows.push({
        network, label: cfg.label, family,
        level: fuelLevel({ family, queuedCount, predictedTxCount24h, nativeBalance: native }),
        queuedCount, predictedTxCount24h, nativeBalance: native.toString(),
      });
    } catch {
      rows.push({ network, label: cfg.label, family, level: 'unknown', queuedCount, predictedTxCount24h, nativeBalance: null });
    }
  }
  return rows;
}
