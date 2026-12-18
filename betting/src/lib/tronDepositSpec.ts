import { tronToHex20, type TronReceiptTransfer } from './tronRead';

/**
 * **TRON 充值「按回执逐笔入账」的纯判定**(T8i,战役「对账优化」,2026-09-29;无 IO,可单测)。
 *
 * ── 它修的是什么 ──────────────────────────────────────────────────────────
 * 真实 TronGrid 按地址查 TRC20 转账**不带事件序号**,扫链原来把幂等键写死成 `交易号:0`。
 * 于是同一笔交易里的第二笔转账(打到另一个我方地址、或同一地址)撞上第一笔的键被当成「已入账」,
 * **钱不到账、零信号**;先扫到的那笔低于最低额时更糟 —— 第二笔的钱记给了第二个玩家,
 * 却把第一个玩家的失败留痕单改成「已入账」(订单挂 A、分录记 B,A 还收到到账通知)。
 *
 * 现在 TronGrid 那一行只当「这笔交易里有给这个地址的钱」的线索;拉交易回执,回执 `log` 里每条
 * 「清单内合约 + 收款方是本地址」的转账各自入账,键 `交易号#回执下标`(`tronDepositExternalId`)。
 * **格式刻意与旧的 `交易号:数字` 不同**:否则旧单占着 `:0` 会挡住真实下标为 0 的那笔。
 *
 * ── 存量兼容(防双入账,承重)────────────────────────────────────────────
 * 旧键下已经入过账的单,和新键下的单**同时存在**。本文件的 `allocateTronTx` 决定回执里每一笔转账的去向:
 *   · **精确认领**:单的键就是 `交易号#i` → 回执第 i 笔归它(形状 = 收款地址 + 合约 + 金额,对不上 → 整笔拦下);
 *   · **按件数抵扣**:旧键(`交易号:N`,含人工补记填错下标的)已入账 / 已冲正单,按「同地址 + 同合约 + 同金额」
 *     依次抵掉回执里**还没被精确认领**的同形转账(按回执下标从小到大)—— 抵掉的跳过,其余入账;
 *     **一张旧单找不到可抵的转账 → 整笔拦下**(数据与链上对不上,不许猜);
 *   · **被串过的旧单**(旧键已入账 / 已冲正却还留着 `skipped='below_min'`;或单上的玩家与入账分录的玩家不一致)
 *     → 整笔拦下,交人工(调用方发运维告警)。
 * 同形转账可互换,所以抵掉「下标最小的那几笔」与抵掉任意几笔等价;入账只会认领**没被抵掉**的转账,
 * 而认领一笔没被抵掉的转账不会改变其余转账的抵扣结果(贪心取最小下标,移走一个没被选中的元素,最小值不变)——
 * 这就是「并发 / 重扫 / 逐笔入账时抵扣结论稳定」的依据(调用方另在入账事务里按交易号取 advisory 锁)。
 */

/** 新键:`交易号#回执下标`。**与旧的 `交易号:数字` 必须不同**(见文件头)。 */
export function tronDepositExternalId(txHash: string, logIndex: number): string {
  return `${txHash}#${logIndex}`;
}

/** 这张单的键是不是本交易的回执下标键;是的话返回下标,否则 null(旧键 / 别的交易 / 空)。 */
export function receiptIndexOf(externalId: string | null | undefined, txHash: string): number | null {
  if (!externalId) return null;
  const at = externalId.lastIndexOf('#');
  if (at <= 0) return null;
  if (externalId.slice(0, at).toLowerCase() !== txHash.toLowerCase()) return null;
  const tail = externalId.slice(at + 1);
  return /^\d+$/.test(tail) ? Number(tail) : null;
}

/** 同一交易号下一张单里判定要用的事实(由 IO 层取好喂进来)。 */
export interface TronTxOrderFact {
  id: string;
  externalId: string | null;
  status: string;
  address: string | null;
  tokenContract: string | null;
  receivedBaseUnits: bigint | null;
  /** `metadata.skipped === 'below_min'`(低于最低额的失败留痕标记)。 */
  skippedBelowMin: boolean;
  /** 单上的玩家 / 租户与它入账分录里玩家账户的玩家 / 租户不一致(或有分录却找不到玩家那一腿)。 */
  journalMismatch: boolean;
}

export type TronTxBlockKind = 'corrupted_below_min' | 'journal_user_mismatch' | 'receipt_key_mismatch' | 'legacy_unmatched';

export interface TronTxBlock { kind: TronTxBlockKind; orderId: string }

export interface TronTxAllocation {
  /** 非空 = 这笔交易**整笔不自动入账**(交人工)。 */
  blocked: TronTxBlock | null;
  /** 回执下标 → 精确认领它的单(键 `交易号#下标`)。 */
  claimed: Map<number, string>;
  /** 回执下标 → 抵掉它的旧单。 */
  offset: Map<number, string>;
}

const SETTLED = new Set(['CREDITED', 'REVERSED']);

/** 这张单与这笔转账是不是「同形」:收款地址 + 合约 + 金额。旧单没存合约的,合约一维不比(与原防重组闸同口径)。 */
function sameShape(o: TronTxOrderFact, t: TronReceiptTransfer): boolean {
  if (!o.address || o.receivedBaseUnits === null) return false;
  const to = tronToHex20(o.address);
  if (!to || to !== t.to) return false;
  if (o.tokenContract) {
    const token = tronToHex20(o.tokenContract) ?? o.tokenContract.toLowerCase().replace(/^0x/, '').slice(-40);
    if (token !== t.token) return false;
  }
  return o.receivedBaseUnits === t.baseUnits;
}

/**
 * 被串过的旧单(口径 4):已入账 / 已冲正却还留着低于最低额的失败标记;或单上的玩家与入账分录的玩家不一致。
 * **「留着失败标记」这一条只认旧键单**(T8i 返修 r2):新键失败留痕单在最低额调低后被同一笔钱改成已入账是正常路径
 * (入账那一步已核过收款地址 / 金额 / 合约同一笔,口径 8),标记会留在 metadata 上;按串单算的话,这笔交易里
 * 之后再被扫到的任何一笔都会被整笔拦下、还发一条「曾被别人的钱改成已入账」的假告警。分录玩家对不上那一条新旧键都认。
 */
export function corruptionOf(o: TronTxOrderFact, txHash: string): 'corrupted_below_min' | 'journal_user_mismatch' | null {
  if (SETTLED.has(o.status) && o.skippedBelowMin && receiptIndexOf(o.externalId, txHash) === null) return 'corrupted_below_min';
  if (o.journalMismatch) return 'journal_user_mismatch';
  return null;
}

export const BLOCK_REASON: Record<TronTxBlockKind, string> = {
  corrupted_below_min: '同一交易里有一张「已入账」单还留着低于最低额的失败标记 —— 它曾被别人的钱改成已入账(订单与分录不是同一个玩家)',
  journal_user_mismatch: '同一交易里有一张已入账单,单上的玩家与它入账分录里的玩家不一致',
  receipt_key_mismatch: '同一交易里有一张新键单,它的回执下标对应的转账与单上的地址 / 合约 / 金额对不上',
  legacy_unmatched: '同一交易里有一张旧键已入账单,在链上回执里找不到与它同地址、同合约、同金额的转账(可能是人工补记填错了金额 / 地址)',
};

/**
 * 回执里每一笔转账的去向。`failedOffsets`:低于最低额的留痕那一步传 true —— 旧键下已有的失败留痕单
 * 也按件数抵掉同形转账,免得同一笔小额转账留两张失败单;入账那一步传 false(最低额调低之后,
 * 旧失败单对应的那笔要能按新键入账,旧失败单保持失败、不被改写)。
 */
export function allocateTronTx(
  txHash: string, transfers: readonly TronReceiptTransfer[], orders: readonly TronTxOrderFact[], opts: { failedOffsets: boolean },
): TronTxAllocation {
  const claimed = new Map<number, string>();
  const offset = new Map<number, string>();
  const out = (blocked: TronTxBlock | null): TronTxAllocation => ({ blocked, claimed, offset });

  for (const o of orders) {
    const k = corruptionOf(o, txHash);
    if (k) return out({ kind: k, orderId: o.id });
  }
  const byIndex = new Map(transfers.map((t) => [t.logIndex, t]));
  const legacy: TronTxOrderFact[] = [];
  for (const o of orders) {
    const i = receiptIndexOf(o.externalId, txHash);
    if (i === null) { legacy.push(o); continue; }
    const t = byIndex.get(i);
    if (!t || !sameShape(o, t)) return out({ kind: 'receipt_key_mismatch', orderId: o.id });
    claimed.set(i, o.id);
  }
  const sorted = [...transfers].sort((a, b) => a.logIndex - b.logIndex);
  const take = (o: TronTxOrderFact): boolean => {
    const t = sorted.find((x) => !claimed.has(x.logIndex) && !offset.has(x.logIndex) && sameShape(o, x));
    if (!t) return false;
    offset.set(t.logIndex, o.id);
    return true;
  };
  // 存了合约的在前(精确),没存合约的在后(合约一维不比,可能跨币命中);同一档内按单号,结论与遍历顺序无关。
  const byPrecision = (a: TronTxOrderFact, b: TronTxOrderFact) =>
    (a.tokenContract ? 0 : 1) - (b.tokenContract ? 0 : 1) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  for (const o of legacy.filter((x) => SETTLED.has(x.status)).sort(byPrecision)) {
    if (!take(o)) return out({ kind: 'legacy_unmatched', orderId: o.id });
  }
  if (opts.failedOffsets) {
    for (const o of legacy.filter((x) => x.status === 'FAILED' && x.skippedBelowMin).sort(byPrecision)) take(o);
  }
  return out(null);
}

export type TronTransferVerdict = 'blocked' | 'claimed' | 'offset' | 'free';

export function tronTransferVerdict(a: TronTxAllocation, logIndex: number): TronTransferVerdict {
  if (a.blocked) return 'blocked';
  if (a.claimed.has(logIndex)) return 'claimed';
  if (a.offset.has(logIndex)) return 'offset';
  return 'free';
}

/** 本地址在本交易下已有的单(调用方已按租户 + 地址 + 合约取好)里,判定「这批 TronGrid 行是否都已有着落」要的字段。 */
export interface KnownOrderFact {
  externalId: string | null;
  status: string;
  receivedBaseUnits: bigint | null;
  skippedBelowMin: boolean;
}

/**
 * **重扫对已知键不再拉回执**:同一交易、同一地址、同一合约的这几行 TronGrid 记录,是否每一行都已有一张单
 * 对应(按金额计件:行数 ≤ 同金额的「已入账 / 已冲正单」件数 —— 新键单不论有没有留痕标记,旧键单要没有)。
 * **失败留痕单一律不算**有着落,新键旧键都一样:最低额调低后那笔要能入账,而「现在还低不低于最低额」只有
 * `creditCryptoTransfer` 读当前最低额才判得了(T8i 返修 r2:新键失败单原先算着落,重扫直接跳过、永远入不了账)。
 * 代价是这类行每次重扫都多拉一次回执 —— 与低于一分的灰尘行(本来就不建单、每次都拉)同一量级。
 * 被串过的旧单**不算**(要让回执那一步把它拦下来告警)。
 * 返回每一行的跳过原因,或 null(= 有没着落的行,要拉回执)。
 */
export function knownRowsVerdict(
  txHash: string, rowValues: readonly bigint[], orders: readonly KnownOrderFact[],
): 'already_credited'[] | null {
  const reps = orders.filter((o) => o.receivedBaseUnits !== null && SETTLED.has(o.status)
    && (receiptIndexOf(o.externalId, txHash) !== null || !o.skippedBelowMin));
  const used = new Set<number>();
  const out: 'already_credited'[] = [];
  for (const v of rowValues) {
    const k = reps.findIndex((o, i) => !used.has(i) && o.receivedBaseUnits === v);
    if (k < 0) return null;
    used.add(k);
    out.push('already_credited');
  }
  return out;
}
