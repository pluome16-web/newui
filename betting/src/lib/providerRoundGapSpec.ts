/**
 * 「两个看不见的缺口」的**口径层**(纯函数、无 IO、无 `server-only`、客户端安全)。
 *
 * PRD `docs/prd/2026-09-04-growth-audit-fixes.md` §3.4 + D-4 / D-5(已定稿冻结)——
 * **2026-09-15,T06 按厂牌重画,并接上补计** 后推翻两处,推翻指针见该 PRD `:50` 与
 * `:124`/`:132`,权威规格现在是 `docs/prd/2026-09-15-provider-loss-accrual.md` §3.5。
 * 取数在 `providerRoundGap.ts`(带 `server-only`),**判定全在这里** ——
 * 埋进 SQL 的口径没法喂数据跑一遍,只能 grep 源码,而 grep 证明不了它此刻在算什么
 *(纪律 ②ˣ)。
 *
 * ## 这个缺口为什么现有机制发现不了
 *
 * - **payoutOnly 厂牌的整局结算缺口**:返佣曾按整局净亏计提(2026-09-17 起改按每日有效投注,不再读整局事件;这张表仍为「按局触发」的活动服务),而净亏最大的正是**全输局**。
 *   cryptogame 的 `round.settled` 只在**派彩函数体内**发 —— 没赢就没有那一行,
 *   于是全输局天然没有终结事件,返佣一分不计。EliteHubz 下的 JILI/JDB 同理
 *   (2026-09-14 实测:JILI 8699 局 0 局收到完结,JDB 303 局 0 局)。
 *   **T06 起补计任务(`lossAccrual.ts`)会把这类局的「输光了」也变成一个会发的事件**,
 *   所以这一层不再是「只度量,不改判据」——本面板现在同时反映补计后的覆盖情况。
 * - **explicit 厂牌**(如 EliteHubz 的 PRGM):有独立的「局已完结」动词,不发钱也落行,
 *   出现缺口 = 对方少发了 complete,这里**不**补计,仍是「找供应商核对」的待办。
 * - **D-5 迟到回滚**:日结跑完之后才到达的回滚,那部分返水**不追**(PO 2026-09-04 裁定,
 *   本节口径未变)。
 *
 * ## 折叠单位:供应商 + 厂牌(T06 起,不再只按供应商)
 *
 * 一条登记盖住整家供应商,必然有一批是错的(2026-09-14 实测的同一份证据)。
 * 折叠键 = `(provider, vendor)`;`vendor` 由平台游戏码剥前缀后取厂牌段
 * (`elitehubzReconcileSpec.vendorSegmentOfPlatformCode`,与悬单折叠处**同一个函数**)。
 * cryptogame 没有厂牌这一层,`vendor` 恒 `null`,单独一行。
 */

import { settlementSignalOf } from './providerCapabilities';
import { LOSS_ACCRUAL_TOLERANCE_HOURS } from './lossAccrualSpec';

/** 扫描窗口。**不许算全量** —— `AnalyticsEvent` 是全平台事件表,反连接天然贵。 */
export const GAP_WINDOW_DAYS = 7;

/**
 * 单次扫描的上限。两侧各一个,**任一侧越界就不出数**(见 `GapOverflow`)。
 *
 * 为什么是"不出数"而不是"截断出数":截断掉的是**已结算事件那一侧**的话,
 * 少一条就多一个假缺口 —— 那正是「正常的不许黄」要防的形态。
 * 宁可明写「数据量超出本面板的扫描上限」,也不要给一个偏大的缺口数。
 */
export const GAP_ROUND_CAP = 50_000;
export const GAP_SETTLED_CAP = 200_000;
export const GAP_ANOMALY_CAP = 20_000;

export type MetricTone = 'ok' | 'warn' | 'accepted';

/** 一局收到过的整局结算事件的来源集合(可能多条:多笔派彩合法多条)。空集合 = 完全没有。
 *  缺 `source` 字段的老事件(该字段是 T06 才加的)按 `realtime` 处理 —— 它们全部来自
 *  改动之前唯一存在的那条路径。 */
export type SettledSource = 'realtime' | 'backfill' | 'lossAccrual';

/** 一局的原始事实(由取数层聚合出来,本层不碰 IO)。 */
export interface VendorRoundFact {
  provider: string;
  /** null = 该供应商没有厂牌这一层(如 cryptogame)。 */
  vendor: string | null;
  firstBetAt: Date;
  /** 「到期时刻」——`lossAccrualSpec.lossAccrualDueAt` 同一口径(有 `roundSettleTime`
   *  用它,没有就是 `firstBetAt + pendingRoundHours`)。**只在没有任何结算事件时才被
   *  读取**(④⑤⑥三档判定用它,与补计任务「已到期」的定义完全一致);已结算的局这个
   *  字段不参与任何判定,数据层可以给任意占位值(通常就传 `firstBetAt`)。 */
  dueAt: Date;
  /** 净下注 = Σ BET − Σ REFUND,已夹到 0。 */
  netBetCents: bigint;
  /** 这一局收到过的整局结算事件来源集合。 */
  settledSources: ReadonlySet<SettledSource>;
  /** 补计之后又来了真实派彩(仅在 `settledSources` 含 `lossAccrual` 时有意义;
   *  数据层判定:有 `lossAccrual` 事件 且 局内现在有 `pendingRoundsSpec.closesRound` 命中
   *  的行——即真的派彩 / 退款 / 收回派彩 / BetNSettle 下注行)。 */
  latePayoutAfterAccrual: boolean;
  /** 补计之后对方注单查询仍非 Complete(仅 EliteHubz 且已补计的局才有意义;
   *  null = 不适用——非 EliteHubz,或这一局压根没被补计过,或对方还没拉到过这一局)。 */
  counterpartyStillOpen: boolean | null;
}

/** 折叠键(供应商 + 厂牌)一行的八列结果(PRD §3.5)。 */
export interface VendorGapRow {
  provider: string;
  vendor: string | null;
  /** ① 已过宽限期、净下注 > 0 的局数(分母)。 */
  totalRounds: number;
  /** ② 实时(含补漏)有结算的局数。 */
  realtimeSettled: number;
  /** ③ 我方补计的局数(仅有 lossAccrual 来源、没有 realtime/backfill 来源)。 */
  lossAccrued: number;
  /** ④ 到期不满补计容忍时长,还没补上——不算缺口。 */
  pending: number;
  /** ⑤ 到期时刻早于上线水位,不回补——不算缺口。 */
  preLaunchExpired: number;
  /** ⑥ 到期超过容忍时长仍无任何结算事件——真缺口。 */
  stillGap: number;
  /** ⑥ 那些局的净下注额合计——「涉及多少钱的返佣没算」。 */
  gapBetCents: bigint;
  /** ⑦ ③ 里「补计后又来了真实派彩」的局数。 */
  latePayoutAfterAccrual: number;
  /** ⑧ ③ 里「补计后对方注单仍非 Complete」的局数(只读核对,不阻止补计)。 */
  counterpartyMismatch: number;
  tone: MetricTone;
  verdict: string;
  disposition: string;
}

/**
 * 一局有没有「实时(含补漏)」来源的结算事件。**缺失/未登记的 source 按 realtime 算**——
 * T06 之前唯一存在的路径就是它,老事件没有这个字段。
 */
function hasRealtimeOrBackfillSource(sources: ReadonlySet<SettledSource>): boolean {
  for (const s of sources) if (s === 'realtime' || s === 'backfill') return true;
  return false;
}

/**
 * 按 `(provider, vendor)` 折叠。**每个折叠键一行,零缺口的也要出现**——
 * 「这家这个厂牌在窗口里有 N 局、缺口 0」本身就是「正常的不许黄」那一半的证据面。
 *
 * `cutoffOf(provider)` 取该供应商自己的宽限期边界(`providerLimitsFor(...).
 * pendingRoundHours` 换算出的 `now − pendingRoundHours`)——**宽限期与补计同源**,
 * 不再是一个全供应商共用的宽限期常量(T06 之前那一个已删除)。
 * `sinceOf(provider)` 取上线水位(`SystemState[provider-loss-accrual:since]`);
 * 查不到(还没首跑过)传 `null` —— 此时全部未结算局落「仍缺口」(不落「上线前到期」,
 * 因为没有水位就无法判定"早于水位",宁可算缺口也不要把「还没首跑」的状态误判成「已知接受」)。
 */
export function foldVendorGaps(
  rounds: readonly VendorRoundFact[],
  now: Date,
  cutoffOf: (provider: string) => Date,
  sinceOf: (provider: string) => Date | null,
  toleranceHours = LOSS_ACCRUAL_TOLERANCE_HOURS,
): VendorGapRow[] {
  const by = new Map<string, VendorGapRow>();
  const keyOf = (provider: string, vendor: string | null) => `${provider}|${vendor ?? ''}`;

  for (const r of rounds) {
    if (r.firstBetAt >= cutoffOf(r.provider)) continue; // 还在宽限期内:局可能没打完,不算缺口
    if (r.netBetCents <= 0n) continue; // 整局撤销:不进分母也不进分子

    const key = keyOf(r.provider, r.vendor);
    let row = by.get(key);
    if (!row) {
      row = {
        provider: r.provider, vendor: r.vendor, totalRounds: 0, realtimeSettled: 0, lossAccrued: 0,
        pending: 0, preLaunchExpired: 0, stillGap: 0, gapBetCents: 0n,
        latePayoutAfterAccrual: 0, counterpartyMismatch: 0,
        tone: 'ok', verdict: '', disposition: '',
      };
      by.set(key, row);
    }
    row.totalRounds += 1;

    const signal = settlementSignalOf(r.provider, r.vendor);
    const hasAnySettlement = r.settledSources.size > 0;

    if (signal === 'explicit') {
      // explicit 行 ③④⑤⑦⑧ 恒为 0(PRD §3.5)——没有结算事件就直接算「仍缺口」,
      // 不做补计意义上的三档细分(那套细分只服务 payoutOnly 的补计流程)。
      if (hasAnySettlement) row.realtimeSettled += 1;
      else { row.stillGap += 1; row.gapBetCents += r.netBetCents; }
      continue;
    }

    // payoutOnly:先看有没有结算事件,没有再按「到期」三档细分。
    if (hasAnySettlement) {
      if (hasRealtimeOrBackfillSource(r.settledSources)) {
        row.realtimeSettled += 1;
      } else {
        row.lossAccrued += 1;
        if (r.latePayoutAfterAccrual) row.latePayoutAfterAccrual += 1;
        if (r.counterpartyStillOpen === true) row.counterpartyMismatch += 1;
      }
      continue;
    }

    // 没有任何结算事件——按到期时刻(`r.dueAt`,与补计任务同一口径)分三档(§3.5)。
    const since = sinceOf(r.provider);
    const dueAt = r.dueAt;
    if (since !== null && dueAt.getTime() < since.getTime()) {
      row.preLaunchExpired += 1;
    } else if (now.getTime() - dueAt.getTime() < toleranceHours * 3_600_000) {
      row.pending += 1;
    } else {
      row.stillGap += 1;
      row.gapBetCents += r.netBetCents;
    }
  }

  for (const row of by.values()) {
    const signal = settlementSignalOf(row.provider, row.vendor);
    Object.assign(row, vendorGapVerdict(row.provider, row.vendor, row.stillGap, signal));
  }

  return [...by.values()].sort((a, b) => (b.stillGap - a.stillGap)
    || a.provider.localeCompare(b.provider) || (a.vendor ?? '').localeCompare(b.vendor ?? ''));
}

/**
 * 每家供应商的**机理说明**(与厂牌无关,写给「这家为什么会有缺口」用)。
 * 登记表按 `PROVIDER_FIELDS`(接入面的供应商注册表)动态枚举 —— **接第三家不登记会红**
 *(`test/providerRoundGap.test.ts`),否则新供应商会静默拿到一句和它无关的说明。
 */
export const PROVIDER_GAP_NOTE: Record<string, string> = {
  cryptogame: '结构性暴露:整局结算事件只在派彩路径里发,全输局天然没有 —— 而净亏最大的正是全输局。补计任务会把这类局的「输光了」补成一条结算事件,正常时这里的缺口应为 0。',
  elitehubz: '按厂牌区分:JILI/JDB 只在派彩时给信号(与 cryptogame 同形,靠补计任务补);其余厂牌(如 PRGM)有独立的「局已完结」动词,不发钱也会落行并发事件——这类厂牌出现缺口 = 对方没发 complete,需要找供应商核对。',
};

export function providerGapNote(provider: string): string {
  return PROVIDER_GAP_NOTE[provider]
    ?? '该供应商未登记缺口机理 —— 接新家时要在 providerRoundGapSpec.PROVIDER_GAP_NOTE 写清它的整局结算动词是什么,否则这一行的数没法解读。';
}

/**
 * 一行的语气/判定/处置。判据只看 `stillGap`(⑥)——那是唯一「真缺口」的列;
 * ④⑤都是「知道、还没到该管的时候」,不参与行级 tone。
 */
export function vendorGapVerdict(
  provider: string, vendor: string | null, stillGap: number, signal: 'explicit' | 'payoutOnly',
): { tone: MetricTone; verdict: string; disposition: string } {
  void vendor; // 目前判据不按厂牌分支,保留形参位置以便将来厂牌级细分
  if (stillGap <= 0) return { tone: 'ok', verdict: '无缺口', disposition: '无需处置' };
  if (signal === 'payoutOnly') {
    return { tone: 'warn', verdict: '仍缺口', disposition: '补计任务落后或未运行,看服务状况里补计任务那一行' };
  }
  return { tone: 'warn', verdict: '不满足', disposition: `找供应商核对:这些局为什么没有整局结算(${provider})` };
}

// ───────────────────────── D-5:冲正里没追回的量(本节口径未变)─────────────────────────

/** 一条 `reversal.anomaly` 事件里的三个数(payload 形状见 `eventTypes.ts`)。 */
export interface ReversalAnomalyFact {
  effectFailures: number;
  rebateLegacySkipped: number;
  rebateLateAfterDailySettle: number;
  referralLateAfterDailySettle: number;
}

export interface ReversalTotals extends ReversalAnomalyFact {
  /** 窗口内有多少次冲正留了痕(三个数都为 0 时不会留痕,所以它 ≥ 任意一个数的"次数"口径)。 */
  events: number;
}

export function foldReversalAnomalies(rows: readonly ReversalAnomalyFact[]): ReversalTotals {
  const t: ReversalTotals = { events: 0, effectFailures: 0, rebateLegacySkipped: 0, rebateLateAfterDailySettle: 0, referralLateAfterDailySettle: 0 };
  for (const r of rows) {
    t.events += 1;
    t.effectFailures += r.effectFailures;
    t.rebateLegacySkipped += r.rebateLegacySkipped;
    t.rebateLateAfterDailySettle += r.rebateLateAfterDailySettle;
    t.referralLateAfterDailySettle += r.referralLateAfterDailySettle;
  }
  return t;
}

export interface ReversalMetricRow {
  key: 'rebateLateAfterDailySettle' | 'referralLateAfterDailySettle' | 'rebateLegacySkipped' | 'effectFailures';
  label: string;
  value: number;
  tone: MetricTone;
  /** 「『冲正后该撤的全撤干净了』这条成立吗」。 */
  verdict: string;
  /** 谁在什么时候拍的板,或者该谁去做。 */
  disposition: string;
  note: string;
}

/**
 * 三个数各自成行。**不许合并成一个「异常数」** —— 三者的处置完全不同:
 * 两个是接受项(可见即可),一个是待办(黄了要查)。
 */
export function reversalMetricRows(t: ReversalTotals): ReversalMetricRow[] {
  return [
    {
      key: 'rebateLateAfterDailySettle',
      label: '日结后到达的回滚 · 返水未追',
      value: t.rebateLateAfterDailySettle,
      // **恒为 accepted,不随数值变黄**:变黄就成了待办,而 PO 已经拍板不追。
      tone: 'accepted',
      // **恒为「不满足」**:判定问的是「冲正后返水完全追回」这条机制上成不成立,
      // 而它结构上就不成立(日结行建出来后不再重算),与本窗口碰巧发生过几次无关。
      verdict: '不满足',
      disposition: 'PO 已接受 · 2026-09-04',
      note: '日结跑完之后才到达的回滚,那部分返水不再追(PRD D-5)。这个数只是让它可见 —— 不需要处理,但要知道有多少。',
    },
    {
      key: 'referralLateAfterDailySettle',
      label: '结算后到达的退款 · 推广佣金未追',
      value: t.referralLateAfterDailySettle,
      // 与返水那一行同理:PO 已拍板不追,恒为接受项,不随数值变黄。
      tone: 'accepted',
      verdict: '不满足',
      disposition: 'PO 已接受 · 2026-09-17',
      note: '推广佣金按下线每天的有效投注次日结算;结算之后才到达的退款,那部分佣金不再追回(PRD 2026-09-17 §3.3)。这个数只是让它可见。',
    },
    {
      key: 'rebateLegacySkipped',
      label: '存量注冲正 · 跳过',
      value: t.rebateLegacySkipped,
      tone: 'accepted',
      verdict: '不适用',
      disposition: '留痕即可 · 存量注',
      note: '交付日之前的计提行没有记录当时实际发了多少返水,减多少无从谈起,所以跳过并计数。存量跑完这个数会自然归零。',
    },
    {
      key: 'effectFailures',
      label: '冲正里某一样没撤成',
      value: t.effectFailures,
      // **这一个不是接受项**:>0 = 有玩家的打码/经验/返佣/返水少撤了一样,要有人去查。
      tone: t.effectFailures > 0 ? 'warn' : 'ok',
      verdict: t.effectFailures > 0 ? '不满足' : '满足',
      disposition: t.effectFailures > 0 ? '需人工排查 —— 看事件里的 firstError' : '无需处置',
      note: '四样副作用逐样独立撤销,某一样失败不打断其余(存点回滚)。这个数 > 0 说明有一样没撤成,不会自动重试。',
    },
  ];
}

/** 缺口面的整体状态。取数层任一侧越界时不出数(见 `GAP_ROUND_CAP` 那段注释)。 */
export type GapOverflow = null | 'rounds' | 'settled' | 'anomalies';

/** 界面文案的单一来源 —— 窗口天数写死在两处的话,改一处另一处就是假话。宽限期改读
 *  各供应商自己的 `pendingRoundHours`(`providerLimitsFor`),这里给个统一展示口径,
 *  逐供应商的准确值由数据层在渲染时各自代入。 */
export function gapWindowLabel(days = GAP_WINDOW_DAYS, graceHours?: number): string {
  return graceHours === undefined
    ? `最近 ${days} 天 · 下注已过各供应商自己的悬单判定小时数仍无整局结算事件的局`
    : `最近 ${days} 天 · 下注已满 ${graceHours} 小时仍无整局结算事件的局`;
}

/** 扫描窗口起点。`cutoff` 由数据层按各供应商自己的 `pendingRoundHours` 分别算,不再是
 *  一个全供应商共用的边界(与「宽限期与补计同源」的要求一致)。 */
export function gapWindow(now: Date, days = GAP_WINDOW_DAYS): { from: Date } {
  return { from: new Date(now.getTime() - days * 86_400_000) };
}
