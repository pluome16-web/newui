import 'server-only';
import crypto from 'node:crypto';
import { ethers } from 'ethers';
import type { DepositNetwork } from '@prisma/client';
import type { TokenConfig } from './networks';
import type { EvmTransferRaw } from './chainEvidenceEvm';
import {
  etherscanChainId, classifyEtherscanResponse, redactEtherscanSecret, parseHexQuantity, splitBlockRange,
  ETHERSCAN_RESULT_CAP, type EtherscanLogRow,
} from './chainEvidenceEtherscanSpec';
import { chainEvidenceRate } from './chainEvidenceRateConfig';

/**
 * **链上独立取数 · EVM 第三方(Etherscan V2)IO 层**(战役「对账优化」T7b 第②段)。`server-only`。
 *
 * ── 独立性边界 ────────────────────────────────────────────────────────────
 * 与 `chainEvidence.ts` / `chainEvidenceEvm.ts` 同一条红线:不 import `src/integrations/chainWatcher.ts`,
 * 不读 `ChainCursor` / `watchUntil`。只做一件事——打 Etherscan V2 的 `logs/getLogs`,把每一行
 * 逐字段映射成**与同源 `chainEvidenceEvm.ts` 写入 `ReconObservation.raw` 完全相同的形状**。
 * 字段对照与实测:`docs/campaigns/2026-09-02-对账优化/verify/t7b/字段对照表.md` 第②段。
 *
 * ── 为什么是 `getLogs`,不是任务卡字面的「按地址查代币转账」(`account/tokentx`)────────
 * `tokentx` 实测不返回 `logIndex`(同源 `factKey` 与 `raw` 都含它),给不出同样的值 → 不许编。
 * `getLogs` 按 topic 过滤、**不带合约地址**:收 = `topic2` 是本地址,付 = `topic1` 是本地址,一次拿到
 * 这个地址全部代币的 Transfer 日志(清单外代币也在内,D-494 ⑦),且带 `logIndex`。
 *
 * ── 执行结果(失败 / 回滚)────────────────────────────────────────────────────
 * 不需要过滤字段:失败交易的日志随状态回滚,**任何日志查询都拿不到**(同源 `eth_getLogs` 同一条
 * 结构性保证)。实测:以太坊 USDT、Arbitrum USDC 各 2 笔 `isError=1` 的 `transfer()`,该块
 * `getLogs` 里属于它们的行都是 0(字段对照表第②段 §3)。
 *
 * ── 过滤没生效 = 失败,不静默收、不静默丢 ──────────────────────────────────────
 * 每一行都校验:`topics[0]` 是 Transfer、`topics[1|2]` 就是查询的地址、`blockNumber` 在请求区间内。
 * 任何一条不符说明对方没按我们的条件过滤(TronScan 匿名时踩过这个形态),整个地址判「取不全」。
 *
 * ── key 在查询参数里(D-523 第 7 条,承重)─────────────────────────────────────
 * 请求 URL 含 `apikey=`,**URL 从不出现在任何返回值 / 日志里**;对方返回的错误文本与本地异常信息
 * 一律先过 `redactEtherscanSecret` 再往外交。
 */

export const TRANSFER_TOPIC = ethers.id('Transfer(address,address,uint256)');

/** 清单外代币的观测——同源形状之外只多这一个键(D-494 ⑦)。清单内的行**不带**这个键。 */
export interface EvmTransferRawMaybeOutsideList extends EvmTransferRaw {
  outsideTokenList?: true;
}

export type FetchEtherscanResult =
  | { status: 'ok'; transfers: EvmTransferRawMaybeOutsideList[] }
  /** 预算在这个地址中途用尽——不是这个地址的问题,是本轮覆盖不够(不回落同源)。 */
  | { status: 'budgetExhausted'; transfers: EvmTransferRawMaybeOutsideList[] }
  /** 真失败(HTTP 错 / 限频 / 过滤没生效 / 单块仍撞上限)——`detail` 已脱敏,可直接落库。 */
  | { status: 'failed'; transfers: EvmTransferRawMaybeOutsideList[]; detail: string };

function apiBase(): string {
  // V2 是一个多链端点,用 `chainid` 区分链;E2E 本地桩在 import 前设置这个 env。
  return process.env.ETHERSCAN_API_BASE || 'https://api.etherscan.io/v2/api';
}

// 每个 key 一个进程内间隔闸(D-523 第 6 条)——**不共用**扫链 / 同源的任何节流闸(独立性)。
// 键用 key 的哈希,内存里也不按原文索引。间隔每次现读 env `ETHERSCAN_MIN_GAP_MS`(T7d,默认 400ms,
// 填错回落默认、由取数 sweep 发告警;见 `chainEvidenceRateConfig.ts`)。
const lastCallAtByKey = new Map<string, number>();
async function throttle(apiKey: string): Promise<void> {
  const id = crypto.createHash('sha256').update(apiKey).digest('hex');
  const wait = (lastCallAtByKey.get(id) ?? 0) + chainEvidenceRate('ETHERSCAN_MIN_GAP_MS') - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCallAtByKey.set(id, Date.now());
}

const padTopic = (address: string) => ethers.zeroPadValue(ethers.getAddress(address), 32).toLowerCase();
const addressFromTopic = (topic: string) => ethers.getAddress('0x' + topic.slice(-40));

type Direction = 'in' | 'out';

/**
 * 单个地址 × 块闭区间 `[fromBlock, toBlock]`,收付两向各查到底;撞上限按块对半切(闭区间,
 * 不漏块不重块),切到单块仍撞 → 失败。`configuredTokens` 只用来给清单内的行取 `symbol`
 * 与判断是不是清单外代币,**不用来过滤请求**。
 */
export async function fetchEtherscanTransfersForAddress(
  network: DepositNetwork, apiKey: string, address: string, configuredTokens: readonly TokenConfig[],
  fromBlock: number, toBlock: number, budget: { remaining: number },
): Promise<FetchEtherscanResult> {
  const chainId = etherscanChainId(network);
  const transfers: EvmTransferRawMaybeOutsideList[] = [];
  if (chainId === null) return { status: 'failed', transfers, detail: `${address}(${network} 没有登记 Etherscan chainid)` };
  if (toBlock < fromBlock) return { status: 'ok', transfers };

  const addrTopic = padTopic(address);
  const symbolOf = (contract: string) => configuredTokens.find((t) => t.contract.toLowerCase() === contract.toLowerCase())?.symbol ?? null;
  const seen = new Set<string>(); // 自己转给自己时收付两向都会命中同一行,只收一次

  for (const dir of ['in', 'out'] as Direction[]) {
    // 显式栈,先处理左半段:区间按块号从小到大推进。
    const stack: [number, number][] = [[fromBlock, toBlock]];
    while (stack.length > 0) {
      const [a, b] = stack.pop() as [number, number];
      if (budget.remaining <= 0) return { status: 'budgetExhausted', transfers };
      budget.remaining--;
      await throttle(apiKey);
      const params = new URLSearchParams({
        chainid: String(chainId), module: 'logs', action: 'getLogs',
        fromBlock: String(a), toBlock: String(b), topic0: TRANSFER_TOPIC,
        ...(dir === 'in' ? { topic2: addrTopic, topic0_2_opr: 'and' } : { topic1: addrTopic, topic0_1_opr: 'and' }),
        page: '1', offset: String(ETHERSCAN_RESULT_CAP),
      });
      params.set('apikey', apiKey);
      let json: unknown;
      try {
        const res = await fetch(`${apiBase()}?${params.toString()}`);
        if (!res.ok) return { status: 'failed', transfers, detail: `${address}(HTTP ${res.status})` };
        json = await res.json();
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        // 先脱敏、后截断——反过来的话,key 被从中间切开时前半截会躲过替换。
        return { status: 'failed', transfers, detail: `${address}(请求失败:${redactEtherscanSecret(msg, apiKey).slice(0, 120)})` };
      }
      const verdict = classifyEtherscanResponse(json);
      if (verdict.kind === 'error') {
        return { status: 'failed', transfers, detail: `${address}(Etherscan:${redactEtherscanSecret(verdict.reason, apiKey).slice(0, 160)})` };
      }
      if (verdict.kind === 'tooLarge') {
        const halves = splitBlockRange(a, b);
        if (!halves) return { status: 'failed', transfers, detail: `${address}(区块 ${a} 单块结果仍达上限 ${ETHERSCAN_RESULT_CAP} 条,核不了)` };
        stack.push(halves[1], halves[0]);
        continue;
      }
      for (const r of verdict.rows) {
        const mapped = mapRow(r, dir, addrTopic, a, b, symbolOf);
        if (mapped === 'skip') continue;
        if (typeof mapped === 'string') return { status: 'failed', transfers, detail: `${address}(${mapped})` };
        const k = `${mapped.transactionHash}:${mapped.logIndex}`;
        if (seen.has(k)) continue;
        seen.add(k);
        transfers.push(mapped);
      }
    }
  }
  return { status: 'ok', transfers };
}

/**
 * 一行 → 同源形状。返回字符串 = 这一行不合格(过滤没生效 / 缺字段),整个地址判失败;
 * 返回 `'skip'` = 不是一笔代币金额(清单外合约的 ERC-721 Transfer,4 个 topic),跳过。
 */
function mapRow(
  r: EtherscanLogRow, dir: Direction, addrTopic: string, a: number, b: number,
  symbolOf: (contract: string) => string | null,
): EvmTransferRawMaybeOutsideList | 'skip' | string {
  const topics = Array.isArray(r.topics) ? (r.topics as unknown[]) : null;
  const blockNumber = parseHexQuantity(r.blockNumber);
  const logIndex = parseHexQuantity(r.logIndex);
  if (!topics || topics.some((t) => typeof t !== 'string') || typeof r.address !== 'string' || !ethers.isAddress(r.address)
    || typeof r.data !== 'string' || !/^0x[0-9a-fA-F]*$/.test(r.data) || typeof r.transactionHash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(r.transactionHash)
    || blockNumber === null || logIndex === null) {
    return 'Etherscan 响应缺字段,与字段对照表要求不符';
  }
  const t = topics as string[];
  // 过滤是否真的生效:事件签名、地址位、块区间,三样都要对得上。
  if ((t[0] ?? '').toLowerCase() !== TRANSFER_TOPIC) return 'Etherscan 返回了非 Transfer 事件,过滤没生效';
  const addrPos = dir === 'in' ? 2 : 1;
  if ((t[addrPos] ?? '').toLowerCase() !== addrTopic) return 'Etherscan 返回了与查询地址无关的行,过滤没生效';
  if (blockNumber < a || blockNumber > b) return `Etherscan 返回了区间 ${a}-${b} 之外的块 ${blockNumber},过滤没生效`;

  const symbol = symbolOf(r.address);
  if (symbol === null && t.length !== 3) return 'skip';
  if (t.length < 3) return 'Etherscan 响应的 Transfer 缺 topic,与字段对照表要求不符';

  const raw: EvmTransferRawMaybeOutsideList = {
    transactionHash: r.transactionHash,
    logIndex,
    from: addressFromTopic(t[1]),
    to: addressFromTopic(t[2]),
    value: r.data && r.data !== '0x' ? BigInt(r.data).toString() : '0',
    blockNumber,
    token: symbol ?? ethers.getAddress(r.address),
  };
  if (symbol === null) raw.outsideTokenList = true;
  return raw;
}
