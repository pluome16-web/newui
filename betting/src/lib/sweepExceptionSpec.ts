import { usdCentsFromBaseUnits } from './fundsMath';
import { reconExceptionKind, type ReconExceptionKind } from './reconExceptionSpec';
import type { SweepMismatchReason } from './sweepVerifySpec';

/**
 * 归集验真 MISMATCH → 差错单细类(T35,战役「对账优化」)。无 IO、不带 `server-only`——
 * 服务层 `sweepVerify.ts` 建单时读这一份,不许各自另判一遍。
 * PRD `docs/prd/2026-09-22-reconciliation-system.md` 第 16 / 109 行 · §3.3 D03 · 台账 D-473②。
 *
 * PO 口径(D-473②):「链上核不到」(没有这笔交易 / 交易里没有对应转账)是**严重**——
 * 可能是有人拿一笔假归集掩盖资金去向;「金额不符」是**一般**;缺合约是「核不了」不是
 * 「证实造假」(D-474①),也是一般。
 */
export const SWEEP_MISMATCH_KIND: Record<SweepMismatchReason, ReconExceptionKind> = {
  not_on_chain: reconExceptionKind('theirs_missing'),
  no_matching_transfer: reconExceptionKind('theirs_missing'),
  missing_contract: reconExceptionKind('field_diff'),
  amount_mismatch: reconExceptionKind('amount_diff'),
};

export interface SweepMismatchDiff {
  diffMinor: bigint | null;
  diffUsdCents: bigint | null;
  diffUnit: string | null;
}

/**
 * 原因码对应的差错单差额三字段。只有 `amount_mismatch` 有意义的差额:
 * 差额 = 回报 − 链上(最小单位),`diffUnit` 写代币合约;能按该代币精度换算美元分的
 * 用 `fundsMath.usdCentsFromBaseUnits`,精度未知(`decimals` 为 `null`,如合约不在当前
 * 链配置里)就留空,不猜。其余三个原因码没有可写的差额,统一 `null`。
 */
export function sweepMismatchDiff(
  reason: SweepMismatchReason,
  args: { reportedBaseUnits: bigint; onChainBaseUnits: bigint; tokenContract: string; decimals: number | null },
): SweepMismatchDiff {
  if (reason !== 'amount_mismatch') return { diffMinor: null, diffUsdCents: null, diffUnit: null };
  const diffMinor = args.reportedBaseUnits - args.onChainBaseUnits;
  return {
    diffMinor,
    diffUsdCents: args.decimals === null ? null : usdCentsFromBaseUnits(diffMinor, args.decimals),
    diffUnit: args.tokenContract,
  };
}

/**
 * 存量行(没有单的 MISMATCH,建单前这套逻辑还没上线)/ `sweep-ack` 处置时,从
 * `SweepRecord.verifyNote` 原文反推原因码——判定逻辑与文案完全对齐 `sweepVerifySpec.ts`
 * 四种 MISMATCH 文案(一字不改)。
 *
 * 推不出(比如取数层写进来的是链上补录/Tron 侧更具体的说明文案,而不是判定层那句通用兜底)
 * → 返回 `null`,调用方按 `theirs_missing` 从严处理(任务卡第②段第7条)。
 * ⚠️ 大小写重复行的 `verifyNote` 是另一句固定文案(`normalizeSweepTxHashes` 写的),
 * 那些行本来就带 `acknowledgedAt`、不会进「未处置」清单,调用方不会拿它的 note 来问这个函数。
 */
export function sweepMismatchReasonFromNote(note: string | null): SweepMismatchReason | null {
  if (!note) return null;
  if (note === '链上没有这笔交易') return 'not_on_chain';
  if (note === '记录缺代币合约(旧格式行),无法核对') return 'missing_contract';
  if (note === '交易里没有「该充值地址 → 该国库地址」的这个代币转账') return 'no_matching_transfer';
  if (note.startsWith('金额不符:')) return 'amount_mismatch';
  return null;
}
