import 'server-only';
import type { DepositNetwork } from '@prisma/client';
import { prisma } from './prisma';
import { creditCryptoTransfer, type CreditCryptoResult } from './deposits';
import { networkConfig, type TokenConfig } from './networks';
import { readTronReceiptTransfers, tronToHex20, type TronReceiptRead } from './tronRead';
import { tronThrottle } from './tronRate';
import { knownRowsVerdict } from './tronDepositSpec';
import { txHashVariants } from './manualDepositSpec';
import { fireAlert } from './opsAlert';

/**
 * **TRON 充值:TronGrid 行 → 回执 → 逐笔入账**(T8i,战役「对账优化」,2026-09-29)。扫链(`chainWatcher.scanTron`)
 * 与玩家「已转账但没到账?」重扫(`depositRescan.rescanTron`)共用这一份 —— 两边各写一遍,就会一边修好、一边还在吞钱。
 *
 * TronGrid 按地址查的转账**不带事件序号**,所以它那一行只当线索:「这笔交易里有给这个地址的钱」。
 * 真正入账的依据是交易回执(`/wallet/gettransactioninfobyid`)里的 `log`:每条「本代币合约 + 收款方是本地址」的转账
 * 各自入账,键 `交易号#回执下标`。判定口径全在 `tronDepositSpec.ts`,本文件只做取数与接线。
 *
 * 三条承重口径:
 *   ① **拉不到回执 → 这几行不入账,调用方把这个地址记成「没翻完」、游标不推进**(DEP-5);**绝不退回 `交易号:0`**。
 *   ② **已有着落的行不拉回执**(`knownRowsVerdict`):重扫 / 没翻完重来时,同一笔交易不会每次都多吃一次限额。
 *   ③ 回执每次都过 `tronThrottle`(与扫链翻页同一道进程内节流闸);不取链头(TronGrid 行本来就是 only_confirmed)。
 */

/** TronGrid `/v1/accounts/{addr}/transactions/trc20` 的一行里本文件用得到的字段(真实响应**没有** `event_index`)。 */
export interface TronGridRow { transaction_id: string; value: string }

export interface TronIntakeResult {
  /** 每一笔被处理的转账 / 每一行已有着落的记录各一条(重扫按它分栏计数)。 */
  results: CreditCryptoResult[];
  /** 这批行里有几笔交易拉不到回执(>0 = 调用方要把这个地址记成没翻完)。 */
  receiptFailures: number;
  /** 最近一次拉不到回执的原因(给扫链留痕 / 玩家提示)。 */
  lastFailWhy: string | null;
}

/**
 * 处理一个地址、一个代币的一页 TronGrid 行。`receipts` 是**这一趟**(一次扫链 / 一次重扫)的回执缓存,
 * 同一笔交易打到本租户多个地址时只拉一次。只缓存拉成功的 —— 拉失败的下一次遇到还要再试。
 */
export async function intakeTronRows(args: {
  tenantId: string; network: DepositNetwork; token: TokenConfig; address: string;
  rpcUrl: string; apiKey: string | null; rows: readonly TronGridRow[];
  receipts: Map<string, Extract<TronReceiptRead, { kind: 'mined' }>>;
}): Promise<TronIntakeResult> {
  const out: TronIntakeResult = { results: [], receiptFailures: 0, lastFailWhy: null };
  if (args.rows.length === 0) return out;
  const cfg = networkConfig(args.network);
  const channel = args.network.toLowerCase();
  const addrHex = tronToHex20(args.address);
  const tokenHex = tronToHex20(args.token.contract);

  // 按交易号分组(保持出现顺序):同一交易给同一地址的两笔,TronGrid 会给两行。
  const groups = new Map<string, bigint[]>();
  for (const r of args.rows) {
    const values = groups.get(r.transaction_id) ?? [];
    values.push(BigInt(r.value));
    groups.set(r.transaction_id, values);
  }

  // 本地址在这些交易下已有的单(本租户、本合约)—— 一页一次查询。
  const txids = [...groups.keys()];
  const known = await prisma.depositOrder.findMany({
    where: {
      tenantId: args.tenantId, channel, address: args.address, tokenContract: args.token.contract,
      txHash: { in: txids.flatMap((t) => txHashVariants(t)) },
    },
    select: { txHash: true, externalId: true, status: true, receivedBaseUnits: true, metadata: true },
  });

  for (const [txHash, values] of groups) {
    const mine = known
      .filter((o) => (o.txHash ?? '').toLowerCase() === txHash.toLowerCase())
      .map((o) => ({
        externalId: o.externalId, status: o.status, receivedBaseUnits: o.receivedBaseUnits,
        skippedBelowMin: (o.metadata as Record<string, unknown> | null)?.skipped === 'below_min',
      }));
    const verdict = knownRowsVerdict(txHash, values, mine);
    if (verdict) {
      for (const reason of verdict) out.results.push({ status: 'skipped', reason });
      continue;
    }

    let receipt = args.receipts.get(txHash);
    if (!receipt) {
      await tronThrottle();
      const read = await readTronReceiptTransfers(args.rpcUrl, args.apiKey, txHash);
      if (read.kind !== 'mined') {
        out.receiptFailures++;
        out.lastFailWhy = read.why;
        continue; // 不入账、不猜下标;调用方据此不推进游标
      }
      receipt = read;
      args.receipts.set(txHash, receipt);
    }

    const ours = receipt.transfers.filter((t) => t.to === addrHex && t.token === tokenHex);
    if (ours.length === 0) {
      // TronGrid 说这笔交易里有给本地址的钱,回执里却找不到 —— 两个数据源对不上。以链上回执为准不入账,
      // 但**不静默**:告警交人工(不卡游标:回执是链上事实,卡住只会让整条链永远重扫)。
      console.error(`[tronDepositIntake] 回执里找不到 TronGrid 报的那笔 network=${args.network} tx=${txHash}`);
      await fireAlert({
        key: `deposit-tron-receipt-mismatch:${args.network}:${txHash}`,
        severity: 'warn',
        title: `充值扫链:${args.network} 交易回执里找不到 TronGrid 报告的转账`,
        detail: `交易 ${txHash} · TronGrid 列出了一笔转入本平台充值地址的转账,链上回执里没有对应的 Transfer 日志,这笔没有入账。请人工核对。`,
      }).catch(() => {});
      for (let i = 0; i < values.length; i++) out.results.push({ status: 'skipped', reason: 'receipt_mismatch' });
      continue;
    }
    for (const t of ours) {
      out.results.push(await creditCryptoTransfer({
        network: args.network, token: args.token, txHash, logIndex: t.logIndex,
        toAddress: args.address, baseUnits: t.baseUnits, confirmations: cfg.confirmations,
        tronReceipt: { transfers: receipt.transfers },
      }));
    }
  }
  return out;
}
