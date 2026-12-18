import 'server-only';
import { prisma } from './prisma';
import { ELITEHUBZ_PROVIDER } from './providerGames';
import { providerConfigValue, ensureProviderIntegration } from './providerIntegration';
import { EH_RECONCILE_LOOKBACK_DAYS } from './elitehubzReconcile';
import {
  settleCalendar, revShareBpOf, payableOfGgr, isStaleUnmatchedDay,
} from './providerSettlementCore';

// EliteHubz 的**日汇总读侧**(T14,PRD §3.7 B3)。
//
// 回答的问题:**这一天,我方与对方各算出多少、对不上的是哪几局、该付多少。**
//
// ── 归日:GMT+0,与 T12 拉取 / T13 勾对同一把尺子 ────────────────────────────
// 对方的结算日是 `SettleDate`(GMT+0 自然日);cryptogame 是 UTC+8。
// **两家不同**,而写死任何一把的表现是「每天首尾两批注单错日、金额侧完全正常、零报错」——
// 所以日历是 `providerSettlementCore` 的入参。这里传 0。
//
// ── 我方当日金额从哪来:**只有一处**,勾对那一遍 ─────────────────────────────
// 我方 `ProviderTransaction` 上**没有**对方的结算时刻,所以「这一局算哪天」只能由
// 对方那一局的 `SettleDate` 决定(判定在 `providerReconcile.resolveDay`)。
// T13 勾对时已经按这条口径算出了当日我方/对方合计,写进 `raw.reconcile`。
// **本文件读它,不另算一遍** —— 另算的话必然要再实现一次归日,而「同一口径两处各写一遍」
// 是本项目的头号缺陷源(banner 尺寸、返水周期键、撞单号判定各栽过一次)。
// 所以 EliteHubz 用不上通用层的 `bucketDayRows` / `aggregateProviderDay` ——
// 那一族要的是**对方下发的归日基准**(cryptogame 的 `roundSettleTime`),EliteHubz 没有;
// 硬喂进去每一行都会掉进「未归日」桶,而那看起来像「这一天没有交易」。
//
// ── 本家**没有月单** ────────────────────────────────────────────────────────
// 对方有没有月度结算接口,去函问题 29 至今未答(PRD §3.7 B3,Q5=A)。
// 所以 `monthly` 这一档**返回一句话,不返回 0**:一个写着「应付 $0.00」的月度卡片
// 和「我们还没有这个接口」在页面上长得一模一样,而前者会被当成真数 —— 绿灯骗人。

/** EliteHubz 的结算日历:**GMT+0**(对方 `SettleDate` 口径,P-11)。 */
export const EH_SETTLE_CAL = settleCalendar(0);

/** 结算页默认回看的日单天数。与 cryptogame 的 30 天一致,便于两边对照着看。 */
export const EH_OVERVIEW_DAYS = 30;

/** `raw.reconcile` 里那一条差异记录(T13 写进去的形状)。金额是「分」的字符串。 */
interface RawEntry {
  cls?: string; key?: string; gameCode?: string | null; roundRef?: string | null;
  orderId?: string | null; tenantId?: string | null; userId?: string | null;
  ours?: { bet?: string; payout?: string } | null;
  theirs?: { bet?: string; payout?: string; result?: string | null } | null;
  txAnchor?: string; keyRelaxed?: boolean; hasOtherLegs?: boolean; theirsZeroAmount?: boolean;
}
interface RawReconcile {
  at?: string; diffFlag?: string;
  counts?: Record<string, number>;
  oursTotals?: { bet?: string; payout?: string };
  theirsTotals?: { bet?: string; payout?: string };
  entries?: RawEntry[];
  truncated?: number;
}

const cents = (v: unknown): bigint => {
  const s = typeof v === 'string' ? v.trim() : '';
  return /^-?\d+$/.test(s) ? BigInt(s) : 0n;
};

/** 结算页上的一行日单(金额一律「分」的字符串,BigInt 安全序列化)。 */
export interface EhDailyRow {
  id: string;
  settleDate: string;
  diffFlag: string;
  pulledAt: string | null;
  resolvedAt: string | null; resolvedBy: string | null; resolveNote: string | null;
  tamperCount: number;
  /** 勾对跑过没有。false = `raw.reconcile` 还没写过这一天(那一档不许显示成「相符」)。 */
  reconciled: boolean;
  oursBetCents: string; oursPayoutCents: string; oursGgrCents: string;
  theirsBetCents: string; theirsPayoutCents: string; theirsGgrCents: string;
  /** 我方这一天参与勾对的局数(matched + 三类差异)。**不是注数** —— 一局可能有多笔下注。 */
  ourRoundCount: number;
  counts: {
    matched: number; theirsOnly: number; oursOnly: number; amountDiff: number;
    theirsZeroAmount: number; keyRelaxed: number; txAnchorMismatch: number; otherLegs: number;
  };
  /** 应付 = GGR × 分成率。**费率未配时为 null**,页面据此只显示 GGR。 */
  payableCents: string | null;
  /** 这一天的差异清单被截断了几条(`EH_RECONCILE_EVIDENCE_CAP`)。>0 要在页面上说出来。 */
  evidenceTruncated: number;
  /** 这一天是否已滑出勾对回看窗口(滑出后不会再被重对)。 */
  outOfWindow: boolean;
}

/** 「陈年未对上」的一条:我方有真金、对方不认,且已经不可能再自愈。 */
export interface EhStaleUnmatchedRow {
  settleDate: string;
  key: string;
  gameCode: string | null;
  roundRef: string | null;
  tenantId: string | null;
  userId: string | null;
  betCents: string;
  payoutCents: string;
  hasOtherLegs: boolean;
  /** 已经陈了多少天(相对回看窗口最早那天)。 */
  ageDays: number;
}

export interface EhSettlementOverview {
  provider: 'elitehubz';
  /** 归日尺子,页面要写给运营看 —— 两家不同,不写出来必然被拿去互相比对。 */
  settleTz: 'GMT+0';
  daily: EhDailyRow[];
  /** **本家没有月单**:这句话就是这一档的全部内容,页面照原样显示,不显示 0。 */
  monthlyUnavailableReason: string;
  /** 分成率(基点)。null = 未配置 → 全部 `payableCents` 为 null,只显示 GGR。 */
  revShareBp: number | null;
  /** 应付合计。**费率未配 = null**,不是 0。 */
  payableTotalCents: string | null;
  ggrTotalCents: string;
  staleUnmatched: EhStaleUnmatchedRow[];
  /** 陈年清单里被证据上限截掉、因此**数不全**的天数。>0 说明这一档是下限,不是全量。 */
  staleTruncatedDays: number;
  lookbackDays: number;
  lastPulledAt: string | null;
  /** 最后一次成功拉取距今几天(null = 从没拉到过)。 */
  staleDays: number | null;
}

/**
 * 「本家没有月单」的那句话。**单源** —— 页面与守卫读同一份,免得两处说法不一样。
 *
 * ⚠️ 这串会**原样渲染进 antd 的 Text**,所以里面不许出现 markdown 的 `**`(会显示成字面星号,
 * 实机验收撞过一次)。要加粗就由页面拆成 `<Text strong>`。
 */
export const EH_NO_MONTHLY_REASON =
  '对方是否提供月度结算接口(以及分成率、结算周期、汇率口径)在去函问题 29 中至今未答。'
  + '所以这里不是「应付 $0.00」,是「还没有这个东西」—— 一个 0 会被当成真数拿去打款。'
  + '对方给出接口后再补这一档;在那之前请按上面的逐日汇总与对方线下核。';

/** `ehDailyView` 的入参行 —— 只取它用得到的那几列,单测可以直接构造(不需要库)。 */
export interface EhStatementRow {
  id: string;
  settleDate: string;
  diffFlag: string;
  pulledAt: Date | null;
  resolvedAt: Date | null;
  resolvedBy: string | null;
  resolveNote: string | null;
  tamperCount: number;
  raw: unknown;
}

/**
 * **判定本体(无 IO)**:一批日单行 + 此刻 + 分成率 → 页面要的全部数字。
 *
 * 抽出来是因为这里的每一条都决定钱或决定「有没有人去要这笔钱」:
 * 归日窗口、陈年判定、费率未配时不算应付。埋在取数函数里的话,守卫只能 grep 源码,
 * 而 grep 永远证明不了那个符号此刻指的是什么(纪律 ②ˣ)。
 */
export function ehDailyView(
  rows: EhStatementRow[],
  opts: { now: Date; revShareBp: number | null; lookbackDays?: number },
): Omit<EhSettlementOverview, 'provider' | 'settleTz' | 'monthlyUnavailableReason'> {
  const { now, revShareBp } = opts;
  const lookbackDays = opts.lookbackDays ?? EH_RECONCILE_LOOKBACK_DAYS;
  const daily: EhDailyRow[] = [];
  const stale: EhStaleUnmatchedRow[] = [];
  let staleTruncatedDays = 0;
  let ggrTotal = 0n;
  let payableTotal: bigint | null = revShareBp === null ? null : 0n;

  const oldestCovered = EH_SETTLE_CAL.shiftDay(
    EH_SETTLE_CAL.shiftDay(EH_SETTLE_CAL.dayKeyOf(now), -1), -(lookbackDays - 1));

  for (const r of rows) {
    const rec = (((r.raw ?? null) as Record<string, unknown> | null)?.reconcile ?? null) as RawReconcile | null;
    const ourBet = cents(rec?.oursTotals?.bet);
    const ourPayout = cents(rec?.oursTotals?.payout);
    const theirBet = cents(rec?.theirsTotals?.bet);
    const theirPayout = cents(rec?.theirsTotals?.payout);
    const ggr = ourBet - ourPayout;
    const c = rec?.counts ?? {};
    const counts = {
      matched: c.matched ?? 0, theirsOnly: c.theirsOnly ?? 0, oursOnly: c.oursOnly ?? 0,
      amountDiff: c.amountDiff ?? 0, theirsZeroAmount: c.theirsZeroAmount ?? 0,
      keyRelaxed: c.keyRelaxed ?? 0, txAnchorMismatch: c.txAnchorMismatch ?? 0,
      otherLegs: c.otherLegs ?? 0,
    };
    const payable = payableOfGgr(ggr, revShareBp);
    const outOfWindow = isStaleUnmatchedDay(EH_SETTLE_CAL, r.settleDate, now, lookbackDays);

    ggrTotal += ggr;
    if (payableTotal !== null && payable !== null) payableTotal += payable;

    daily.push({
      id: r.id,
      settleDate: r.settleDate,
      diffFlag: r.diffFlag,
      pulledAt: r.pulledAt?.toISOString() ?? null,
      resolvedAt: r.resolvedAt?.toISOString() ?? null,
      resolvedBy: r.resolvedBy, resolveNote: r.resolveNote,
      tamperCount: r.tamperCount,
      reconciled: rec != null,
      oursBetCents: ourBet.toString(), oursPayoutCents: ourPayout.toString(), oursGgrCents: ggr.toString(),
      theirsBetCents: theirBet.toString(), theirsPayoutCents: theirPayout.toString(),
      theirsGgrCents: (theirBet - theirPayout).toString(),
      ourRoundCount: counts.matched + counts.oursOnly + counts.amountDiff,
      counts,
      payableCents: payable === null ? null : payable.toString(),
      evidenceTruncated: rec?.truncated ?? 0,
      outOfWindow,
    });

    // ── 陈年未对上(裁决 D-38)──────────────────────────────────────────────
    // 只收**已滑出回看窗口**的那些天的 `oursOnly`。窗口内的是在途局(对方还没结清),
    // 会在下一轮勾对里自愈 —— 收进来的话这一档天天有人,而永远有人的清单没人看。
    if (!outOfWindow) continue;
    const ours = (rec?.entries ?? []).filter((e) => e.cls === 'oursOnly');
    // 证据清单有条数上限,所以这一天可能**数不全**。悄悄少列比列不全更糟:
    // 那是「我方有真金对方不认」的清单,少一条就是少一笔要去找对方要的钱。
    if ((rec?.truncated ?? 0) > 0 && ours.length) staleTruncatedDays++;
    for (const e of ours) {
      stale.push({
        settleDate: r.settleDate,
        key: e.key ?? '(无键)',
        gameCode: e.gameCode ?? null,
        roundRef: e.roundRef ?? null,
        tenantId: e.tenantId ?? null,
        userId: e.userId ?? null,
        betCents: cents(e.ours?.bet).toString(),
        payoutCents: cents(e.ours?.payout).toString(),
        hasOtherLegs: !!e.hasOtherLegs,
        ageDays: Math.max(0, Math.round(
          (Date.parse(`${oldestCovered}T00:00:00Z`) - Date.parse(`${r.settleDate}T00:00:00Z`)) / 86_400_000)),
      });
    }
  }

  const lastPulled = rows.filter((r) => r.pulledAt).map((r) => r.pulledAt!)
    .sort((a, b) => b.getTime() - a.getTime())[0] ?? null;

  return {
    daily,
    revShareBp,
    payableTotalCents: payableTotal === null ? null : payableTotal.toString(),
    ggrTotalCents: ggrTotal.toString(),
    // 最陈的排最前 —— 越久越不可能是在途,越该先去找对方。
    staleUnmatched: stale.sort((a, b) => (a.settleDate < b.settleDate ? -1 : a.settleDate > b.settleDate ? 1 : 0)),
    staleTruncatedDays,
    lookbackDays,
    lastPulledAt: lastPulled?.toISOString() ?? null,
    staleDays: lastPulled ? Math.floor((now.getTime() - lastPulled.getTime()) / 86_400_000) : null,
  };
}

/**
 * 结算页 EliteHubz 那一档的全部数据。**只读,零资金动作。**
 *
 * 这里只做两件 IO:取近 N 天的日单行、取平台卡上的分成率。判定全在 `ehDailyView`。
 */
export async function ehSettlementOverview(days = EH_OVERVIEW_DAYS, now = new Date()): Promise<EhSettlementOverview> {
  const since = EH_SETTLE_CAL.shiftDay(EH_SETTLE_CAL.dayKeyOf(now), -days);
  const rows = await prisma.providerDailyStatement.findMany({
    where: { provider: ELITEHUBZ_PROVIDER, settleDate: { gte: since } },
    orderBy: { settleDate: 'desc' },
    select: {
      id: true, settleDate: true, diffFlag: true, pulledAt: true,
      resolvedAt: true, resolvedBy: true, resolveNote: true, tamperCount: true, raw: true,
    },
  });

  // 分成率:平台卡上那一格。**取值经 `revShareBpOf`,认不出来一律 null** ——
  // 未配就不算应付(PRD §3.7 B3:不许拿一个猜的费率算钱)。
  await ensureProviderIntegration(ELITEHUBZ_PROVIDER);
  const revShareBp = revShareBpOf(providerConfigValue(ELITEHUBZ_PROVIDER, 'revShareBp'));

  return {
    provider: 'elitehubz',
    settleTz: 'GMT+0',
    monthlyUnavailableReason: EH_NO_MONTHLY_REASON,
    ...ehDailyView(rows, { now, revShareBp }),
  };
}
