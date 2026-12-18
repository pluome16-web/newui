/**
 * **EVM「按时间戳二分找块」· 中立文件**(战役「对账优化」T7e,D-494①)。
 *
 * 这段逻辑原来长在 `src/lib/payoutProbe.ts`(出款探针,追查一笔提现是不是已经广播过)里,
 * 是一个私有函数。链上独立取数层(`chainEvidenceEvm.ts`)需要同一段逻辑把「日窗」换算成
 * 「区块区间」,而取数层的禁止 import 名单(`test/reconExceptionImportGuard.test.ts`)挡住了
 * 任何 `payout*.ts` —— 独立性边界的一部分(PRD §2.2.1),取数层不许依赖出款执行层。
 *
 * 所以搬到这个中立文件:**不 import 任何 `payout*.ts` / 扫链文件**,也不带 `server-only`
 * ——纯逻辑 + 一个由调用方注入的「取某个块的时间戳」回调,单测能直接喂内存里的假数据,
 * 不需要真节点、也不需要 `ethers.JsonRpcProvider`(那样纯层测试才能直接 import 它)。
 *
 * `payoutProbe.ts` 与 `chainEvidenceEvm.ts` 各自构造自己的 `BlockTimestampFetcher`
 * (分别包一层 `ethers.JsonRpcProvider`),算法本身**行为逐字不变**——L-181 要求的
 * 「抽出前后全部调用方逐个核」就是核这一条。
 */

export type BlockTimestampFetcher = (blockNumber: number) => Promise<number | null>;

/**
 * 回看窗口 `[lo, hi]` 内第一个时间戳 `≥ targetSec` 的块;整个窗口(含 `hi`)都早于
 * `targetSec` 则返回 `hi + 1`(语义:「没有任何块可认,从这往后都不用扫」)。
 * 取不到某个块的时间戳(节点报错、异常返回)时返回 `null` —— 调用方按「查不了」处理
 * (fail-closed:宁可让人看,不当成「没有」)。
 */
export async function firstBlockAtOrAfter(
  fetchTimestamp: BlockTimestampFetcher, lo: number, hi: number, targetSec: number,
): Promise<number | null> {
  const hiTs = await fetchTimestamp(hi);
  if (hiTs === null) return null;
  if (hiTs < targetSec) return hi + 1; // 链头都早于下限:没有任何块可认
  let a = lo; let b = hi;
  while (a < b) {
    const mid = Math.floor((a + b) / 2);
    const ts = await fetchTimestamp(mid);
    if (ts === null) return null;
    if (ts < targetSec) a = mid + 1; else b = mid;
  }
  return a;
}
