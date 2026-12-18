/**
 * 六合彩 `lottery-tick` 结算阶段的判定口径(纯层:无 IO、无 `server-only`,单测直接喂)。
 * 战役「六合彩结算吞吐」T05 · PRD `docs/prd/2026-09-17-lottery-settle-throughput.md` §3.4。
 *
 * ── 为什么要有这一层 ────────────────────────────────────────────────────────
 * `lottery-tick` 是结算的**唯一入口**。原来它每轮把捡到的「结算中」期次一期一期跑到结完,没有时间上限;
 * 所有定时任务在同一个 worker 里排队串行,一期 5 万注会把返水日结、对账等别的任务整段堵住。
 * 改成「每轮有预算 + 按批轮询」之后,**谁先结、给几批、什么时候停、谁算滞留**都是口径问题,
 * 而它们只有喂真实形状跑一遍才证得了(纪律 ②ˣ:源码守卫分不出「字符串还在,但它指的东西变了」)。
 * `lottery.ts` 只负责取数与接线,结论全在这里。
 *
 * ── 四条口径 ────────────────────────────────────────────────────────────────
 * ① **最近进展时刻** = max(该期注单 settledAt 的最大值, 期次 updatedAt)。期次刚进结算中、一注还没结时
 *    由 `updatedAt` 兜底。**排序与滞留判据共用这一个函数**,各写一遍的形态是「排序说它最该先结,
 *    滞留却说它刚有进展」。不能只看 `updatedAt`:结算过程一行都不写 `LotteryDraw`
 *    (`test/lotterySettleDeferred.test.ts` ⑤),大期次的 `updatedAt` 永远最老,按它排会永远排第一。
 * ② **只差收尾的先收尾**:待结注单为 0、还没标已开奖的期次,在分配批之前全部收尾 ——
 *    不算批、不占保底、不参与轮询。
 * ③ **按批轮询**:其余期次按①升序,每期每次只给一批,一圈给完再从头给;**每给一批之前查预算**,
 *    但**本轮第一批无条件放行** —— 否则预算小于「走到第一批」的耗时时一批都不结,期次永远卡在结算中。
 * ④ **滞留** = 仍在结算中且①早于 10 分钟前。按本轮预算是否用尽分两种说法:
 *    没用尽 → 「卡住」(有能力却没推进 = 出错);用尽 → 「积压」(同时结算的期次太多、轮不到)。
 *    推翻了 D-189 的「结算中超过 10 分钟」(那条在分轮续跑下会把大期次误报)。
 */

import { lotteryDayOf } from './lotteryConfig';

// ── 三个滞留阈值(2026-09-18 T10 从 `lottery.ts` 搬来,全仓只此一份)────────────────────────
// 读它们的有三处:`lottery.ts` 的 `runLotteryTick`(定时任务结果里的计数)· `serviceHealth.tenantLotteryCronRow`
// (中心托管下租户服务状况页按本租户实时查)· `tenantCronSpec`(租户那一行的文案)。各写一份的形态是
// 「平台那边说 2 小时、租户这边按 3 小时数」,两处代码单看都对。下面三段注释原样随数字搬来。

/**
 * 「封盘多久还没人录开奖」算超期。
 *
 * 真实六合彩开奖在封盘后半小时内,所以 2 小时已经宽到不会误报班次交接。
 * 之所以要有这个数:**封盘之后不会再有任何东西自己动** —— 录号是纯人工动作,
 * 没人录就永远停在 CLOSED,而玩家的注单一直是「待开奖」、钱一直冻着。
 * 2026-08-11 盘点在生产库里撞到实例:一期 07-31 封的盘挂了 11 天,3 张注单冻着,
 * 没有任何东西提醒过运营 —— 后台「待录入」列表里躺着,不主动打开那页就不知道。
 */
export const STALE_CLOSED_MS = 2 * 60 * 60_000;

/**
 * 「封盘等录号」从哪一刻起算(2026-09-24,PRD 2026-09-24-lottery-draw-reschedule §3.5)。
 *
 * 常规期次(开奖日期 ≤ 截止那天)= 截止时间,与原来一模一样。
 * **官方延期、只改了开奖日期没重开投注**的期次:截止时间停在原来那天,而开奖在几天之后 ——
 * 照原口径它会在延期那几天里一直亮「封盘超过 2 小时还没录号」,告警被当成噪音,真出事时没人看。
 * 所以把截止时间**平移到开奖日期的同一时刻**:周二 21:15 封盘、改到周四开奖 → 周四 21:15 起算。
 *
 * 不用「开奖日当天 0 点」:延期期次会从当天凌晨一直黄到晚上开奖,整个白天都是误报。
 * 开奖日期为空(回填前的存量)= 截止时间。
 */
export function closedStaleAnchor(closeAt: Date, drawDate: string | null | undefined): Date {
  if (!drawDate || !/^\d{4}-\d{2}-\d{2}$/.test(drawDate)) return closeAt;
  const closeDay = lotteryDayOf(closeAt);
  if (drawDate <= closeDay) return closeAt;
  const days = Math.round((Date.parse(`${drawDate}T00:00:00Z`) - Date.parse(`${closeDay}T00:00:00Z`)) / 86_400_000);
  return new Date(closeAt.getTime() + days * 86_400_000);
}

/** 这一期已封盘的期次此刻算不算「等录号超期」。两处计数(定时任务结果 · 租户服务状况页)共用它。 */
export function isStaleClosed(d: { closeAt: Date; drawDate: string | null }, now: Date): boolean {
  return now.getTime() - closedStaleAnchor(d.closeAt, d.drawDate).getTime() >= STALE_CLOSED_MS;
}

/**
 * 「录完开奖号多久还没审核通过」算超期(T04,2026-09-13)。
 *
 * **沿用同一个 2 小时**(指挥官选定,PO 可推翻):两态对玩家的效果一样 —— 钱冻着、只能靠人。
 * 时间锚是 `enteredAt`(`enterDraw` 写、`rejectDraw` 清),不是 `closeAt`:
 * 封盘很久之后才录号的期次,录号那一刻起才开始「等审核」。
 * 改这个数要同改 `cronDegraded.ts` 里那句话中的「2 小时」(`test/lotteryStaleEntered.test.ts` 钉着)。
 */
export const STALE_ENTERED_MS = STALE_CLOSED_MS;

/**
 * 「结算中」**多久没有进展**算不正常(T05,2026-09-18 · PRD 2026-09-17-lottery-settle-throughput §3.4)。
 *
 * ⚠️ **推翻 D-189,见 PRD 2026-09-17-lottery-settle-throughput §3.4。** 原判据是「结算中超过 10 分钟」、
 * 时间锚是期次 `updatedAt`(= 进入结算中的时刻),理由是「每轮最多捡 20 期、一两分钟就结完」。
 * 分轮续跑之后那条理由不成立了:每轮结算有 30 秒预算、多期按批轮询,一期 5 万注要跨好几轮才结完,
 * 而它**每一轮都在推进** —— 照旧判据它会在第 10 分钟被误报成「卡住」,而一行常年黄着的卡片等于把整页关掉。
 *
 * **新判据**:仍在结算中,且「最近一次进展时刻」早于 10 分钟前。进展时刻 =
 * max(该期注单 settledAt 的最大值, 期次 updatedAt),口径只有一份(`lotteryTickSpec.lastProgressAt`),
 * 轮询排序读的也是它。PO 定的可接受口径是「持续有进展」(Q4=A),10 分钟一注未结不满足它,无论原因。
 * 按本轮预算是否用尽分两种说法(`cronDegraded` 的 `lottery-tick`):没用尽 = 卡住(出错)· 用尽 = 积压(轮不到)。
 *
 * **为什么还是 10 分钟**:与 `STALE_CLOSED_MS` 的 2 小时性质不同 —— 那一档是「该有人来干活而没人干」,
 * 这一档是「机器该干没干成」。每轮都会给每期至少一批的机会(轮询 + 首批保底),单轮 ≤ 预算 30 秒,
 * 10 分钟一注都没结只可能是出了事或严重积压。
 *
 * 改这个数要同改 `cronDegraded.ts` 里那两句话中的「10 分钟」——
 * 两处各写一份,`test/lotterySettleDeferred.test.ts` ⑥ 钉着它们对得上。
 */
export const STALE_SETTLING_MS = 10 * 60_000;

/** 一期「结算中」期次在本轮开始时的事实(由调用方一次查完本轮全部期次)。 */
export interface SettlingDrawFacts {
  id: string;
  tenantId: string;
  /** 期次行的 updatedAt —— 进入结算中之后结算过程不再写这一行,所以它就是「进入结算中的时刻」。 */
  updatedAt: Date;
  /** 该期注单 settledAt 的最大值;一注都没结过时为 null。 */
  lastSettledAt: Date | null;
  /** 该期还处于「待结算」的注单数。 */
  pending: number;
}

/** 按 (期次, 注单状态) 聚合的一行:该组注单 settledAt 的最大值与注数。 */
export interface SettlingBetAggRow { drawId: string; status: string; maxSettledAt: Date | null; count: number }

/**
 * 把「本轮捡到的结算中期次」与「按 (期次, 状态) 聚合的注单」拼成本轮的期次事实。
 * 注单一行都没有的期次(空期次)也要在:待结 0 → 只差收尾。
 */
export function settlingFactsOf(
  draws: ReadonlyArray<{ id: string; tenantId: string; updatedAt: Date }>, agg: readonly SettlingBetAggRow[],
): SettlingDrawFacts[] {
  return draws.map((d) => {
    let lastSettledAt: Date | null = null; let pending = 0;
    for (const r of agg) {
      if (r.drawId !== d.id) continue;
      if (r.maxSettledAt && (!lastSettledAt || r.maxSettledAt.getTime() > lastSettledAt.getTime())) lastSettledAt = r.maxSettledAt;
      if (r.status === 'PENDING') pending += r.count;
    }
    return { id: d.id, tenantId: d.tenantId, updatedAt: d.updatedAt, lastSettledAt, pending };
  });
}

/** ① 最近一次进展时刻。**排序与滞留判据共用它**,不许各写一遍。 */
export function lastProgressAt(d: { updatedAt: Date; lastSettledAt: Date | null }): Date {
  if (d.lastSettledAt && d.lastSettledAt.getTime() > d.updatedAt.getTime()) return d.lastSettledAt;
  return d.updatedAt;
}

/** 按最近进展时刻升序;同一时刻按期次 id 升序,保证同一份输入每次排得一样。 */
export function byProgress<T extends SettlingDrawFacts>(draws: readonly T[]): T[] {
  return [...draws].sort((a, b) => {
    const t = lastProgressAt(a).getTime() - lastProgressAt(b).getTime();
    if (t !== 0) return t;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/**
 * ② 本轮的分工:只差收尾的(待结为 0)先收尾,其余进轮询队列(已按①排好)。
 * 收尾那一组也按①排,只为顺序确定,不影响任何结论。
 */
export function planSettleRound<T extends SettlingDrawFacts>(draws: readonly T[]): { finalizeFirst: T[]; queue: T[] } {
  const sorted = byProgress(draws);
  return { finalizeFirst: sorted.filter((d) => d.pending <= 0), queue: sorted.filter((d) => d.pending > 0) };
}

/** ③ 每给一批之前的预算闸。本轮第一批(`given === 0`)无条件放行。 */
export function mayGiveBatch(given: number, elapsedMs: number, budgetMs: number): boolean {
  return given === 0 || elapsedMs < budgetMs;
}

/** ④ 滞留:进展时刻早于(含)`now - staleMs`。 */
export function isStaleSettling(d: { updatedAt: Date; lastSettledAt: Date | null }, now: Date, staleMs: number): boolean {
  return lastProgressAt(d).getTime() <= now.getTime() - staleMs;
}

/** ④ 滞留的两种说法。判据只有一个:本轮预算是否用尽。 */
export type StaleSettlingKind = 'stuck' | 'backlog';
export function staleSettlingKind(budgetExhausted: boolean): StaleSettlingKind {
  return budgetExhausted ? 'backlog' : 'stuck';
}

// ── 轮询分配本体(IO 由调用方注入)──────────────────────────────────────────

/** 结一期的一次调用的结果(`settleDraw` 的返回值结构上满足它)。 */
export interface SettleCallResult {
  /** 本次结了几批(非空批)。只收尾的调用为 0。 */
  batches: number;
  /** 本次结了几注。 */
  settled: number;
  /** 本次是否确认「已无待结注单」(于是去收尾了)。 */
  drained: boolean;
  /** 本次是否赢得了「结算中 → 已开奖」的收尾抢占。 */
  finalized: boolean;
  /** 本次写进注单的 settledAt(一次调用一个值)。 */
  settledAt: Date;
}

export interface SettleRoundDeps<T extends SettlingDrawFacts> {
  /** 本轮预算(毫秒)。 */
  budgetMs: number;
  /** 结算阶段开始到现在的耗时(毫秒)。**从结算阶段开始计时**,不含前面的封盘与开盘。 */
  elapsedMs: () => number;
  /** 结一期:`maxBatches` 批以内;`maxBatches` 批结完后不再查是否已空(收尾交给下一次调用)。 */
  settle: (d: T, maxBatches: number) => Promise<SettleCallResult>;
  /** 某一期这一轮抛错了(调用方计数 + 留首例)。本轮不再给它批。 */
  onError: (d: T, e: unknown) => void;
}

export interface SettleRoundOutcome {
  /** 本轮结算的批数(收尾不算批)。 */
  batches: number;
  /** 本轮结掉的注单数。 */
  settledBets: number;
  /** 本轮收尾成功(标成已开奖)的期数。 */
  finished: number;
  /** 本轮跑完之后仍留在结算中、留待下轮的期数。 */
  left: number;
  /** 本轮是否因为预算用完而停下(且停下时还有期次没结完)。 */
  budgetExhausted: boolean;
  /** 本轮给过批的期次顺序(一批一条),给测试核「按批轮询」用。 */
  order: string[];
  /** 本轮跑完之后仍在结算中的期次,带上本轮的进展(供滞留判据用)。 */
  remaining: SettlingDrawFacts[];
}

/**
 * 分配循环本体。`lottery.ts` 的 `runLotteryTick` 只把取数、预算与 `settleDraw` 接进来。
 *
 * 收尾(待结为 0 → 标已开奖)**在两处发生,都不算批、都不查预算**:
 *   · 本轮开始时就只差收尾的期次(②),在分配任何一批之前;
 *   · 轮询中某期刚结完最后一批(待结数归 0),紧接着收尾 —— 结完的期次立即投递结算后效果,
 *     不留到下一轮(PRD G3 的上限里那项「本轮结完那几期的结算后效果」)。
 */
export async function runSettleRound<T extends SettlingDrawFacts>(
  draws: readonly T[], deps: SettleRoundDeps<T>,
): Promise<SettleRoundOutcome> {
  const { finalizeFirst, queue } = planSettleRound(draws);
  const st = new Map(draws.map((d) => [d.id, {
    pending: d.pending, lastSettledAt: d.lastSettledAt, done: false, failed: false,
  }]));
  let batches = 0; let settledBets = 0; let finished = 0; let budgetExhausted = false;
  const order: string[] = [];

  const call = async (d: T, maxBatches: number): Promise<SettleCallResult | null> => {
    const s = st.get(d.id)!;
    try {
      const r = await deps.settle(d, maxBatches);
      batches += r.batches;
      settledBets += r.settled;
      s.pending -= r.settled;
      if (r.settled > 0 && (!s.lastSettledAt || r.settledAt.getTime() > s.lastSettledAt.getTime())) s.lastSettledAt = r.settledAt;
      if (r.drained) s.done = true;
      if (r.finalized) finished++;
      return r;
    } catch (e) {
      s.failed = true;
      deps.onError(d, e);
      return null;
    }
  };

  // ② 只差收尾的先收尾:不算批、不占保底、不参与轮询。
  for (const d of finalizeFirst) await call(d, 1);

  // ③ 按批轮询:一圈给完再从头给;每给一批之前查预算,本轮第一批无条件。
  let given = 0;
  const live = (d: T) => { const s = st.get(d.id)!; return !s.done && !s.failed; };
  outer:
  for (;;) {
    const pass = queue.filter(live);
    if (pass.length === 0) break;
    for (const d of pass) {
      if (!live(d)) continue;
      if (!mayGiveBatch(given, deps.elapsedMs(), deps.budgetMs)) { budgetExhausted = true; break outer; }
      given++;
      const r = await call(d, 1);
      if (r && r.batches > 0) order.push(d.id);
      // 刚结完最后一批:紧接着收尾(不算批、不查预算)。
      const s = st.get(d.id)!;
      if (r && !s.done && !s.failed && s.pending <= 0) await call(d, 1);
    }
  }

  const remaining: SettlingDrawFacts[] = draws
    .filter((d) => !st.get(d.id)!.done)
    .map((d) => ({ id: d.id, tenantId: d.tenantId, updatedAt: d.updatedAt, lastSettledAt: st.get(d.id)!.lastSettledAt, pending: st.get(d.id)!.pending }));
  return { batches, settledBets, finished, left: remaining.length, budgetExhausted, order, remaining };
}
