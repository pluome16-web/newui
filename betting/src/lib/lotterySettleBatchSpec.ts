import type { BetOutcome } from './lotteryRules';

// 六合彩结算 / 作废的**批内汇总口径**(战役「六合彩结算吞吐」T04 · PRD `2026-09-17-lottery-settle-throughput` §3.3)。
// **纯层**:无 IO、不挂 `server-only`,单测直接 import(`test/lotterySettleBatchSpec.test.ts`)。
//
// ── 它解决什么 ────────────────────────────────────────────────────────────
// 批内改注单状态从「逐注 updateMany + 改到 0 行就 continue」换成了「一条 UPDATE … RETURNING id」。
// 逐注写法里,「这一注算不算本次结的」与「锚是谁」都藏在遍历顺序里:按 id 升序遍历、
// 改到了才往下走、`??` 首次遇到即为锚。换成一条语句之后,这两件事必须**显式**算:
//   · 只有 RETURNING 回来的 id 才进派彩汇总、打码与事件(别的调用已经改掉的注单不许再入一次账);
//   · 入账锚 = 「本批实际改到的注单里、该玩家(分中奖 / 和局两类)取批顺序最靠前的那张」。
//
// ── 锚为什么按「取批顺序」求,而不是按 RETURNING 的顺序,也不是按 JS 字符串比较 ───────────
// ① RETURNING 的返回顺序 SQL 不保证。依赖它的话,同一批重试可能算出另一个锚 → 四段式幂等键变了
//    → 同一笔派彩记两遍(重复入账,静默)。所以 `updatedIds` 在这里只当**集合**用。
// ② 也不能在 JS 里对 id 做 `<` 比较求最小:取批那句是 `orderBy: { id: 'asc' }`,排序发生在数据库里,
//    用的是库的排序规则(本机 betting_test 是 en_US.UTF-8)。它与 JS 的 UTF-16 码元序对 cuid(全小写字母
//    数字)一致,但对带连字符 / 大写的 id(脚本夹具就有)不保证一致 —— 两种「最小」一旦不同,锚就变了。
//    「取批顺序里最靠前」**逐字等于**改写前「按 id 升序遍历、首次遇到即为锚」取到的那一张。
// 所以:遍历 `batch`(取批顺序),用 `updatedIds` 这个集合过滤 —— 这就是「在内存里按取批的 id 序排序」。

/** 判定完的一注(`judgeBet` 的结果 + 注单上结算要用的字段)。 */
export interface JudgedLotteryBet {
  id: string;
  userId: string;
  play: string;
  option: string;
  amountCents: bigint;
  outcome: BetOutcome;
  /** 实际结算赔率毫值(三中二按命中档取)。 */
  oddsMilli: number;
  payoutCents: bigint;
}

/** 按玩家聚合的入账额 + 锚(四段式幂等键的第四段)。 */
export interface AnchoredAmount { amt: bigint; anchorBetId: string }

/** 派彩额:中奖 = 注额 × 赔率毫值 / 1000(向下取整);和局 = 退还本金;输 = 0。与改写前逐字相同。 */
export function lotteryPayoutOf(amountCents: bigint, outcome: BetOutcome, oddsMilli: number): bigint {
  if (outcome === 'WON') return (amountCents * BigInt(oddsMilli)) / 1000n;
  if (outcome === 'DRAWN') return amountCents;
  return 0n;
}

/**
 * 批量 UPDATE 的三列参数。金额以**十进制字符串**交给数据库侧 `::bigint[]` 转型 —— 绝不经 `Number`
 * (`Number` 在 2^53 以上丢精度,且金额路径禁用浮点)。
 */
export function settleUpdateParams(judged: readonly JudgedLotteryBet[]): { ids: string[]; statuses: string[]; payouts: string[] } {
  return {
    ids: judged.map((b) => b.id),
    statuses: judged.map((b) => b.outcome),
    payouts: judged.map((b) => b.payoutCents.toString()),
  };
}

export interface SettledBatchAggregate {
  /** 本次实际结掉的注单,取批顺序。事件只对它们发。 */
  settled: JudgedLotteryBet[];
  /** 中奖派彩:玩家 → 合计 + 锚。 */
  winByUser: Map<string, AnchoredAmount>;
  /** 和局退本金:玩家 → 合计 + 锚。 */
  drawByUser: Map<string, AnchoredAmount>;
  /** 打码 / 经验营业额:(玩家 × 玩法) → 注额合计。WON / LOST 计,和局不计。 */
  wagerByUserPlay: Map<string, { userId: string; play: string; cents: bigint }>;
}

/**
 * 结算批的汇总。`judged` 必须是**取批顺序**(`orderBy: { id: 'asc' }` 取回来的顺序);
 * `updatedIds` 是批量 UPDATE 的 RETURNING 结果,只当集合用(顺序无关、重复无关)。
 */
export function aggregateSettledBatch(judged: readonly JudgedLotteryBet[], updatedIds: Iterable<string>): SettledBatchAggregate {
  const updated = new Set(updatedIds);
  const settled: JudgedLotteryBet[] = [];
  const winByUser = new Map<string, AnchoredAmount>();
  const drawByUser = new Map<string, AnchoredAmount>();
  const wagerByUserPlay = new Map<string, { userId: string; play: string; cents: bigint }>();
  for (const b of judged) {
    if (!updated.has(b.id)) continue; // 别的调用已经改掉了(或本来就不是待结算):不入账、不打码、不发事件
    settled.push(b);
    if (b.outcome === 'WON' || b.outcome === 'DRAWN') {
      const byUser = b.outcome === 'WON' ? winByUser : drawByUser;
      const cur = byUser.get(b.userId) ?? { amt: 0n, anchorBetId: b.id }; // 首次遇到 = 取批顺序最靠前 = 锚
      cur.amt += b.payoutCents;
      byUser.set(b.userId, cur);
    }
    if (b.outcome === 'WON' || b.outcome === 'LOST') {
      const key = `${b.userId}|${b.play}`;
      const cur = wagerByUserPlay.get(key) ?? { userId: b.userId, play: b.play, cents: 0n };
      cur.cents += b.amountCents;
      wagerByUserPlay.set(key, cur);
    }
  }
  return { settled, winByUser, drawByUser, wagerByUserPlay };
}

/**
 * 作废批的汇总:玩家 → 退款合计 + 锚。口径同 `aggregateSettledBatch`:
 * `batch` 取批顺序,`updatedIds` 只当集合用。
 */
export function aggregateVoidBatch(
  batch: ReadonlyArray<{ id: string; userId: string; amountCents: bigint }>, updatedIds: Iterable<string>,
): Map<string, AnchoredAmount> {
  const updated = new Set(updatedIds);
  const byUser = new Map<string, AnchoredAmount>();
  for (const b of batch) {
    if (!updated.has(b.id)) continue;
    const cur = byUser.get(b.userId) ?? { amt: 0n, anchorBetId: b.id };
    cur.amt += b.amountCents;
    byUser.set(b.userId, cur);
  }
  return byUser;
}
