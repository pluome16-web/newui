import 'server-only';
// 按交易号读一笔链上出款(PRD 2026-09-11 payout-disputed §0「抽出复用」)。
//
// 出款监听、「核实已打款」、「标记已付」三处都要回答同一个问题 ——「这笔交易进块了没有、
// 成功了没有、里面有哪些转账」—— 所以只写这一份,三处各调一次;对得上对不上由调用方用
// `payoutDisputeSpec.matchPayoutTransfers` 判(纯函数,有单测)。
//
// **币与小数位一律由调用方传单据上钉住的**(与 payoutProbe 同一条:在途单不许被改配置波及)。
import { ethers } from 'ethers';
import type { Tenant, DepositNetwork } from '@prisma/client';
import { networkConfig, isNetworkAllowed } from './networks';
import { tenantRpcUrl, tenantTronApiKey, treasuryAddressSet } from './custody';
import { readTronTx, tronToHex20 } from './tronRead';
import type { ChainTxRead } from './payoutDisputeSpec';

const TRANSFER_TOPIC = ethers.id('Transfer(address,address,uint256)').toLowerCase();

/** EVM 地址 / topic → 小写 40 位十六进制,不带 0x。 */
const evmKey = (a: string) => a.toLowerCase().replace(/^0x/, '').slice(-40).padStart(40, '0');

/** 把一个地址归一成 `ChainTransfer` 里用的口径;Tron 地址不合法时返回 null。 */
export function addrKey(network: DepositNetwork, addr: string): string | null {
  return networkConfig(network).family === 'TRON' ? tronToHex20(addr) : evmKey(addr);
}

/** 这条链上本租户已登记(∪ 签名器自报)的出款钱包,已归一。 */
export function treasuryKeys(tenant: Tenant, network: DepositNetwork): Set<string> {
  const t = treasuryAddressSet(tenant);
  const list = networkConfig(network).family === 'TRON' ? t.tron : t.evm;
  const out = new Set<string>();
  for (const a of list) { const k = addrKey(network, a); if (k) out.add(k); }
  return out;
}

export async function readPayoutTx(tenant: Tenant | null, network: DepositNetwork, txHash: string): Promise<ChainTxRead> {
  if (!isNetworkAllowed(network)) return { kind: 'unknown', why: '这条链当前未开放' };
  const cfg = networkConfig(network);
  const rpcUrl = (tenant ? tenantRpcUrl(tenant, network) : null) || cfg.rpcUrl;
  if (!rpcUrl) return { kind: 'unknown', why: '这条链没有配置 RPC 节点' };
  if (cfg.family === 'TRON') {
    const apiKey = (tenant ? tenantTronApiKey(tenant) : null) || process.env.TRONGRID_API_KEY || null;
    return readTronTx(rpcUrl, apiKey, txHash);
  }
  try {
    const provider = new ethers.JsonRpcProvider(rpcUrl);
    const receipt = await provider.getTransactionReceipt(txHash);
    if (!receipt) return { kind: 'not_mined' };
    if (receipt.status === 0) return { kind: 'reverted' };
    const head = await provider.getBlockNumber();
    const transfers = [];
    for (const log of receipt.logs) {
      if ((log.topics[0] ?? '').toLowerCase() !== TRANSFER_TOPIC || log.topics.length < 3) continue;
      // `data` 为 '0x' 时 BigInt 会抛 —— 按 0 记,它本来就对不上任何应付额。
      const baseUnits = log.data && log.data !== '0x' ? BigInt(log.data) : 0n;
      transfers.push({ logIndex: log.index, from: evmKey(log.topics[1]), to: evmKey(log.topics[2]), token: evmKey(log.address), baseUnits });
    }
    return { kind: 'mined', confirmations: head - receipt.blockNumber + 1, transfers };
  } catch (e) {
    return { kind: 'unknown', why: `RPC 请求失败:${e instanceof Error ? e.message.slice(0, 120) : String(e)}` };
  }
}
