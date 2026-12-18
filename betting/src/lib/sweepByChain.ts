import 'server-only';
import type { DepositNetwork, Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { networkConfig, familyOf } from './networks';
import { liveNetworks, tenantRpcUrl, tenantTronApiKey } from './custody';
import { fundedDepositTargets } from './fundedAddresses';
import { usdCentsFromBaseUnits } from './fundsMath';
import type { BalanceFetcher } from './solvency';
import {
  buildChainEntry, mergeChainEntry, markChainFailed, parseChainSnapshot, rescanVerdict,
  type ChainScanDetail, type ChainSweepSnapshot,
} from './sweepByChainSpec';

/**
 * 按链待归集快照的**执行层**(PRD 2026-09-02-sweep-ops-page;判定在 `sweepByChainSpec.ts`)。
 *
 * 快照 = 全站「待归集」的唯一展示源(S1):
 * · 每日偿付核对轮顺带写(逐地址余额那一轮本来就查了,只差存下来);
 * · 「重查这条链」单链现扫后合并写(其余链的数不动);
 * · 新页 / 对账页总数 / 平台偿付列全部读它,谁也不再读 `solvency:` 里的 unswept。
 *
 * 重查是 fire-and-forget(本项目是长驻 node,不是 serverless)—— 接口只登记触发,
 * 页面轮询该链条目的 `at` 变新;失败写 failed/failReason,旧数保留照显(没查到 ≠ 0)。
 */

const snapKey = (tenantId: string) => `sweep-bychain:${tenantId}`;
const rescanKey = (tenantId: string, network: DepositNetwork) => `sweep-rescan:${tenantId}:${network}`;

export async function readChainSnapshot(tenantId: string): Promise<ChainSweepSnapshot | null> {
  const row = await prisma.systemState.findUnique({ where: { key: snapKey(tenantId) } });
  return parseChainSnapshot(row?.value);
}

async function writeChainSnapshot(tenantId: string, snap: ChainSweepSnapshot): Promise<void> {
  const value = JSON.stringify(snap);
  await prisma.systemState.upsert({
    where: { key: snapKey(tenantId) },
    create: { key: snapKey(tenantId), value }, update: { value },
  });
}

/** 扫一条链的地址级明细(该链 funded 地址 × 该链全部代币)。抛错 = 本链失败,由调用方标记。 */
async function scanChain(tenant: Tenant, network: DepositNetwork, fetchBalance: BalanceFetcher): Promise<ChainScanDetail> {
  const cfg = networkConfig(network);
  const rpcUrl = tenantRpcUrl(tenant, network) ?? cfg.rpcUrl ?? null;
  const tronApiKey = tenantTronApiKey(tenant);
  const funded = await fundedDepositTargets(tenant.id);
  const family = familyOf(network);
  // 与偿付同一口径:该链查该**族**的全部 funded 地址(同族地址跨链共用,
  // 只查本链 CREDITED 过的会漏掉「在另一条同族链充值、钱却转到了这条链」的边角)。
  const addrs = [...new Set(funded.filter((f) => familyOf(f.network) === family).map((f) => f.address))];
  const disabled = !liveNetworks(tenant).includes(network);
  const out: ChainScanDetail = { network, failed: false, disabled, addresses: [] };
  for (const address of addrs) {
    const tokens: Array<{ symbol: string; cents: bigint }> = [];
    let cents = 0n;
    for (const tk of cfg.tokens) {
      const base = await fetchBalance({ network, tokenContract: tk.contract, address, rpcUrl, tronApiKey });
      const c = usdCentsFromBaseUnits(base, tk.decimals);
      cents += c;
      if (c > 0n) tokens.push({ symbol: tk.symbol, cents: c });
    }
    if (cents > 0n) out.addresses.push({ address, cents, tokens });
  }
  return out;
}

/**
 * 每日核对轮的落盘入口:solvency 那一轮**已经算好**的地址级明细直接喂进来,
 * 零额外 RPC(接线在 `solvency.runSolvencyCheck`)。失败链翻标记、保留旧数。
 */
export async function writeDailyChainSnapshot(
  tenantId: string,
  details: ChainScanDetail[],
  at: string,
): Promise<void> {
  let snap = await readChainSnapshot(tenantId);
  for (const d of details) {
    snap = d.failed
      ? markChainFailed(snap, d.network, d.failReason ?? '本轮没查到', at)
      : mergeChainEntry(snap, buildChainEntry(d, at));
  }
  if (snap) await writeChainSnapshot(tenantId, snap);
}

/** 重查节流状态(给接口判定与页面显示剩余秒数)。 */
export async function rescanState(tenantId: string, network: DepositNetwork): Promise<{ allowed: boolean; remainSec: number }> {
  const row = await prisma.systemState.findUnique({ where: { key: rescanKey(tenantId, network) } });
  return rescanVerdict(row?.value ?? null, Date.now());
}

/**
 * 重查一条链(fire-and-forget 的执行体)。节流登记由**调用方在触发前**写
 * (先登记后执行 —— 反过来的话执行慢时按钮可被连点)。
 * 先读后写有并发窗口:两运营同点最多多扫一轮,接受(PRD §9 恒定量表)。
 */
export async function markRescanTriggered(tenantId: string, network: DepositNetwork): Promise<void> {
  const value = new Date().toISOString();
  await prisma.systemState.upsert({
    where: { key: rescanKey(tenantId, network) },
    create: { key: rescanKey(tenantId, network), value }, update: { value },
  });
}

export async function rescanChain(tenant: Tenant, network: DepositNetwork, fetchBalance: BalanceFetcher): Promise<void> {
  const at = new Date().toISOString();
  try {
    const detail = await scanChain(tenant, network, fetchBalance);
    const snap = mergeChainEntry(await readChainSnapshot(tenant.id), buildChainEntry(detail, at));
    await writeChainSnapshot(tenant.id, snap);
  } catch (e) {
    // 失败保留旧数、透出原因(旧快照仍显示,页面把 failReason 说出来)
    const snap = markChainFailed(await readChainSnapshot(tenant.id), network, e instanceof Error ? e.message : String(e), at);
    await writeChainSnapshot(tenant.id, snap);
  }
}
