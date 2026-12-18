import 'server-only';
// **出款一律只认一个币**(2026-09-01 盘点 F7)。用户当天的口径是「充值多币种,提现只一个币」。
// ⚠️ 不许改成遍历 `tokens`:那会让「玩家提 USDT」被系统用别的币的合约发出去。
//
// **哪个币由调用方传进来,不在这里查**(2026-09-02 第二轮盘点 #1)。
// 原来这里读 `networkConfig().payoutToken` —— 而那是后台一个可改的单选按钮。
// 这个函数的用途正是「这笔款是不是已经打出去过」,改了币之后它会**找不到旧币的那笔转账**,
// 于是判定"没打过" → 再广播一次 → **同一笔提现付两次**。所以它必须拿**单据上钉住的那个币**去找。
import { ethers } from 'ethers';
import type { Tenant, DepositNetwork } from '@prisma/client';
import { networkConfig, isNetworkAllowed } from './networks';
import { tenantRpcUrl, tenantTronApiKey, treasuryAddressSet } from './custody';
import { findTronTransferTo } from './tronRead';
import { NO_TREASURY_WHY, type ProbeOutcome, type ProbeCandidate } from './payoutDisputeSpec';
// 「按时间戳二分找块」已搬到中立文件 evmBlockTime.ts(T7e,D-494①)——链上独立取数层
// (chainEvidenceEvm.ts)需要同一段逻辑,而取数层的禁止 import 名单挡住了任何 payout*.ts,
// 不许复制一份。这里只改 import,算法与调用方式逐字不变。
import { firstBlockAtOrAfter, type BlockTimestampFetcher } from './evmBlockTime';

// On-chain idempotency probe for a payout that may ALREADY be broadcast — used before
// RE-claiming a stale QUEUED payout, and before refunding a claimed one. A signer that
// broadcast then crashed (or lost the report) before markPayoutSent leaves the row QUEUED;
// re-claiming would re-broadcast → double-pay. Scanning recent token Transfer logs to the
// payout address recovers the lost txHash so we mark SENT instead of paying again.
// (Own module to avoid a withdrawals ↔ payoutWatcher import cycle.)
//
// ── 返回值三态(2026-09-11 PRD payout-disputed §3.6)────────────────────────────
// 原来返回 `string | null`,null 同时表示「没找到」与「查不了」。现在:
//   · `unknown` —— 查不了(未登记金库 / 没配 RPC / 块时间取不到 / 节点报错);
//   · `scanned` —— 查了,附**全部**候选(新的在前)。
// 原来只返回最新一笔,而那一笔若已被别的提现占用,更早那笔真正的候选就被整个跳过了。
// 挑哪一笔、认不认,由调用方交给 `payoutDisputeSpec.decideProbe`(纯函数,有单测)。

const TRANSFER_TOPIC = ethers.id('Transfer(address,address,uint256)');
// eth_getLogs is capped at ~10k blocks by common RPC providers (Infura/Alchemy), so we
// scan in ≤PAGE-block pages from head backwards, newest first. MAX_LOOKBACK bounds total
// work; it covers a long platform outage before a stale re-claim (env-tunable per chain).
const PAGE = 9_000;
const MAX_LOOKBACK = Number(process.env.PAYOUT_PROBE_MAX_BLOCKS || 200_000);

const unknown = (why: string): ProbeOutcome => ({ kind: 'unknown', why });

export async function findExistingPayoutTx(args: {
  tenant: Tenant; network: DepositNetwork; toAddress: string; netBaseUnits: bigint;
  /** 单据上钉住的出款代币合约。**必填** —— 见文件顶部的说明。 */
  tokenContract: string;
  /**
   * 时间下限(验收 D1 阻塞):付款只可能发生在**首次领取**之后(单据 `payoutFirstClaimedAt`,
   * 历史行退到 `createdAt` —— 提现单建立之前更不可能付过)。**两个家族都用**:
   * 原来 EVM 分支没有时间维,同一收款地址上一笔真实付款会被认成这一单的(实测 §5.4)。
   * 缺了它 = 查不了(fail-closed):宁可让人看,也不认一笔时间对不上的转账。
   */
  sinceMs: number;
}): Promise<ProbeOutcome> {
  if (!Number.isFinite(args.sinceMs) || args.sinceMs <= 0) return unknown('单据没有可用的时间下限');
  // 留 5 分钟时钟偏差缓冲(两家族同一个数)。
  const floorMs = args.sinceMs - 5 * 60_000;
  if (!isNetworkAllowed(args.network)) return unknown('这条链当前未开放');
  const cfg = networkConfig(args.network);
  const url = tenantRpcUrl(args.tenant, args.network) || cfg.rpcUrl;
  if (!url) return unknown('这条链没有配置 RPC 节点');
  // **只认我方金库发出的转账**(2026-09-03 Nile 真机实撞):原判据没有 from 维,
  // 任何人给收款地址的转账都会被认成「我们已付款」—— faucet 给玩家钱包的 1000 USDT
  // 被认领成一笔 $88 提现,单据 CONFIRMED 而平台一分没付。金库集合 = 登记 ∪ 签名器自报;
  // 集合为空 = 查不了(fail-closed:宁可让人看,也不认别人的转账,更不当成「没付过」)。
  const treasury = treasuryAddressSet(args.tenant);
  const fromAddresses = cfg.family === 'TRON' ? treasury.tron : treasury.evm;
  if (fromAddresses.length === 0) return unknown(NO_TREASURY_WHY);

  if (cfg.family === 'TRON') {
    return findTronTransferTo(url, tenantTronApiKey(args.tenant) || process.env.TRONGRID_API_KEY || null, {
      toAddress: args.toAddress, tokenContract: args.tokenContract, minBaseUnits: args.netBaseUnits,
      fromAddresses,
      sinceMs: floorMs,
    });
  }

  try {
    const provider = new ethers.JsonRpcProvider(url);
    const head = await provider.getBlockNumber();
    // 块高下限 = 时间下限对应的块(二分块时间戳,≤ log2(回看窗口) 次取块)。
    // 取不到就是查不了 —— 与「金库集合为空」同一方向。
    const tsOf: BlockTimestampFetcher = async (n) => {
      const b = (await provider.send('eth_getBlockByNumber', [ethers.toQuantity(n), false])) as { timestamp?: string } | null;
      return b && typeof b.timestamp === 'string' ? Number(BigInt(b.timestamp)) : null;
    };
    const timeFloor = await firstBlockAtOrAfter(tsOf, Math.max(0, head - MAX_LOOKBACK), head, Math.floor(floorMs / 1000));
    if (timeFloor === null) return unknown('取不到区块时间,算不出时间下限对应的块');
    const floor = Math.max(0, head - MAX_LOOKBACK, timeFloor);
    const padded = ethers.zeroPadValue(ethers.getAddress(args.toAddress), 32);
    const fromTopics = fromAddresses.map((a) => ethers.zeroPadValue(ethers.getAddress(a), 32));
    const candidates: ProbeCandidate[] = [];
    for (let toBlock = head; toBlock >= floor; toBlock -= PAGE) {
      const fromBlock = Math.max(floor, toBlock - PAGE + 1);
      const logs = await provider.getLogs({ address: args.tokenContract, topics: [TRANSFER_TOPIC, fromTopics, padded], fromBlock, toBlock });
      // Newest page first; within a page newest→oldest, so candidates come out newest first.
      for (let i = logs.length - 1; i >= 0; i--) {
        const v = logs[i].data && logs[i].data !== '0x' ? BigInt(logs[i].data) : 0n;
        if (v >= args.netBaseUnits) candidates.push({ txHash: logs[i].transactionHash, baseUnits: v });
      }
      if (fromBlock === floor) break;
    }
    return { kind: 'scanned', candidates };
  } catch (e) {
    return unknown(`RPC 请求失败:${e instanceof Error ? e.message.slice(0, 120) : String(e)}`);
  }
}
