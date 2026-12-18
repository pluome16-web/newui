// 归集回报链上验真的**判定层**(PRD 2026-09-02-sweep-chain-verify)。
// 无 IO、无 `server-only` —— 这正是它能被单测直接喂数据的原因(纪律 ②ᶜ);
// 取数与落库在 `sweepVerify.ts`。
//
// ── 口径 ──────────────────────────────────────────────────────────────────
// 三态(R2,不许折成布尔):VERIFIED 链上对得上 · MISMATCH 验过对不上(含链上无此交易)·
// 判不出(RPC 挂)不在这里出现 —— 执行层直接跳过,保持 PENDING。
// 所有地址/合约比较一律小写(R5:库里 EVM 地址是 checksum 格式,第三方签名器
// 报小写会被精确匹配误拒 —— chainWatcher 的先例就是全程 lowercase)。

export interface TransferFact {
  /** 代币合约地址 */
  contract: string;
  from: string;
  to: string;
  amount: bigint;
}

export interface SweepRowFacts {
  fromAddress: string;
  toAddress: string;
  /** 落库时已转小写;空串 = 旧格式行(理论上不存在,见 schema 注释) */
  tokenContract: string;
  baseUnits: bigint;
}

/**
 * MISMATCH 的原因码(T35,战役「对账优化」,PRD `docs/prd/2026-09-22-reconciliation-system.md`
 * 第 109 行「验真判定不动」)。**判定逻辑与文案一字不改,只加这个码**——细类映射、差额计算
 * 在 `sweepExceptionSpec.ts`,这里只负责「这次 MISMATCH 是哪一种」。
 */
export type SweepMismatchReason =
  | 'not_on_chain' // 链上没有这笔交易
  | 'no_matching_transfer' // 交易里没有对应转账(Tron 回滚也落这里,取数层给的具体文案照旧放 note)
  | 'missing_contract' // 旧格式行缺合约,无法核对
  | 'amount_mismatch'; // 金额不符

export type SweepVerdict =
  | { status: 'VERIFIED' }
  | {
      status: 'MISMATCH'; note: string; reason: SweepMismatchReason;
      /** 仅 `amount_mismatch` 有值:链上实际观测到的金额(最小单位),差额计算要用。 */
      onChainBaseUnits?: bigint;
    };

const lc = (s: string) => s.toLowerCase();

/** ERC20 Transfer(address,address,uint256) 的 topic0。 */
export const ERC20_TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

/**
 * 从 receipt 的原始 log 里解出 ERC20 Transfer 事实。非 Transfer / 形状不对的 log 跳过 ——
 * 一笔交易里常混着别的事件(Approval、内部合约日志),它们不是证据也不是错误。
 */
export function parseErc20Transfers(
  logs: Array<{ address: string; topics: string[]; data: string }>,
): TransferFact[] {
  const out: TransferFact[] = [];
  for (const log of logs) {
    const topics = log.topics ?? [];
    if (lc(topics[0] ?? '') !== ERC20_TRANSFER_TOPIC) continue;
    if (topics.length < 3) continue;
    const addr = (padded: string) => '0x' + padded.replace(/^0x/, '').slice(-40);
    const dataHex = (log.data ?? '0x').replace(/^0x/, '') || '0';
    let amount: bigint;
    try { amount = BigInt('0x' + dataHex); } catch { continue; }
    out.push({ contract: log.address, from: addr(topics[1]), to: addr(topics[2]), amount });
  }
  return out;
}

/**
 * 一行回报 vs 这笔交易里的 Transfer 事实。
 *
 * 金额按「同 (contract, from, to) 的 Transfer 求和」比对 —— 非标准合约一笔交易
 * 同路径拆多条 Transfer 的形态按和算,别把它误杀成 MISMATCH。
 * `transfers = null` 表示**链上没有这笔交易**(节点对不存在的 txHash 返回空,
 * 与「RPC 挂」是两回事 —— 后者根本到不了这里)。
 */
export function verifySweepAgainstTransfers(
  row: SweepRowFacts,
  transfers: TransferFact[] | null,
): SweepVerdict {
  if (transfers === null) return { status: 'MISMATCH', note: '链上没有这笔交易', reason: 'not_on_chain' };
  if (!row.tokenContract) {
    return { status: 'MISMATCH', note: '记录缺代币合约(旧格式行),无法核对', reason: 'missing_contract' };
  }
  const sum = transfers
    .filter((t) => lc(t.contract) === lc(row.tokenContract)
      && lc(t.from) === lc(row.fromAddress)
      && lc(t.to) === lc(row.toAddress))
    .reduce((a, t) => a + t.amount, 0n);
  if (sum === 0n) {
    return { status: 'MISMATCH', note: '交易里没有「该充值地址 → 该国库地址」的这个代币转账', reason: 'no_matching_transfer' };
  }
  if (sum !== row.baseUnits) {
    return {
      status: 'MISMATCH', note: `金额不符:链上 ${sum.toString()},回报 ${row.baseUnits.toString()}(最小单位)`,
      reason: 'amount_mismatch', onChainBaseUnits: sum,
    };
  }
  return { status: 'VERIFIED' };
}

/**
 * 补录扫描的入库筛选:哪些链上 Transfer 算「一次归集」。
 * to 已由取数层按国库过滤(topic 索引);这里再筛 from ∈ 本租户真收到过钱的地址、
 * contract ∈ 该链已知代币 —— 别人打进国库的钱(比如租户自己充值金库)不是归集。
 */
export function isSweepTransfer(
  t: TransferFact,
  args: { fundedLower: Set<string>; knownContractsLower: Set<string> },
): boolean {
  return args.fundedLower.has(lc(t.from)) && args.knownContractsLower.has(lc(t.contract));
}

/**
 * 锚维度里的**代币合约**该写成什么(2026-09-04 本地实撞)。
 *
 * ── 撞到的形态 ────────────────────────────────────────────────────────────
 * 回报入口原来一律写 `body.tokenContract.toLowerCase()`,理由是对的:
 * 锚维度必须归一化,否则同一笔用大小写变体能绕锚开两行。
 * 但那条口径是照 EVM 写的 —— **Tron 的 base58 地址大小写敏感**,
 * 转小写之后就再也解不回原地址了(`tronToHex20('txyz…') === null`)。
 * 于是 Tron 那条链上每一笔归集的验真都必然失败:验真拿这个字段去链上找
 * Transfer 日志,而它已经不是一个合法地址。本地 Nile 实测就卡在这里 ——
 * 交易真实存在、金额也对得上,监控面却红着「验真失败」。
 *
 * ── 判据 ──────────────────────────────────────────────────────────────────
 * 归一化的目的是「同一个币的任何写法都落到同一个值」,**不是「变成小写」**。
 * 所以一律取**登记表里的规范写法**(调用方已按不分大小写找到了这个 token):
 * · TRON 原样返回 —— 那才是能解回 21 字节地址的写法;
 * · EVM 仍转小写 —— 与补录轮(`backfillSweeps` 写 `lc(e.contract)`)以及存量行
 *   保持同一个锚。这里若改成 checksum 写法,同一笔 EVM 归集会被签名器回报和
 *   链上补录各写一行(锚不同 = 绕过唯一约束),那是比现在更糟的形态。
 *
 * 与 `custody.ts` / `withdrawalAddresses.ts` 里「EVM 比大小写不敏感、TRON 精确比」
 * 是同一条既有先例 —— 那两处早就按链族分开了,只有归集回报这一处没跟上。
 */
export function anchorTokenContract(registeredContract: string, family: 'EVM' | 'TRON'): string {
  return family === 'TRON' ? registeredContract : registeredContract.toLowerCase();
}
