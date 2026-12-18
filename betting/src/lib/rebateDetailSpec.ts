// 返水明细的**取数与分组口径**(纯层:无 IO、无 `server-only`,所以每条判定都有行为断言)。
// PRD `docs/prd/2026-09-12-rebate-detail-page.md`。
//
// ── 为什么口径必须在这里,不能留在组件里 ────────────────────────────────────
// 「返水明细」现在有**两套取数**(PRD §12):桌面端一次拿最近 300 条前端翻页,
// 手机端走游标分页无限滚动。两套取数是 PO 定的范围,而**口径只许有一份** ——
// 归属日、按天分组、当日汇总这三样散在两个组件里的形态,就是「同一笔返水在两个
// 页面上归到不同的天」,而两边代码单看都对。纪律 ②ˣ:判定口径要抽成能真跑的纯函数,
// grep 源码永远证明不了那个符号此刻指的是什么。
//
// ── 归属日:两种行两个来源(与计提侧同源)──────────────────────────────────
// · **日结行**按它结算的那一天(`payload.dateKey`)—— 它在第二天凌晨才到账,
//   按到账时刻归的话会夹在第二天的实时行中间,同一天的标题出现两次;
// · **实时行**按到账时刻的站点日期 —— 实时计提**不发 `dateKey`**(已核实
//   `rebateAccrual.ts` 的 emit 只带 groupKey/groupName/mode/turnover/rebate/rateBps/gameCode)。
// 日界一律走 `rebate.rebateDateKey`,**不另写一份** —— 它就是计提侧算 dateKey 的那个函数。

import { rebateDateKey } from './rebate';

/** 计提行的 `groupKey` 带 `rt:` / `dy:` 前缀区分结算方式;**同一个场馆的两种行是一个场馆**。
 *
 *  这一份是**唯一实现**(2026-09-12 收敛):此前 `rebatePlayerView.venueKeyOf` 是私有的、
 *  `api/vip/rewards/route.ts` 里另有一份局部 `stripMode`,两份逐字相同 ——
 *  而前缀规则一改(比如将来加第三种结算方式),漏改的那一份会把整个场馆的行筛丢。 */
export function stripGroupMode(groupKey: string): string {
  return groupKey.startsWith('rt:') || groupKey.startsWith('dy:') ? groupKey.slice(3) : groupKey;
}

/** 明细一行。名字都由接口算好(`rebateLabelSpec.rebateDetailNames`),页面不拼。 */
export interface RebateDetailRow {
  at: string;
  /** 日结行:它结算的那一天。实时行与老行为 null。 */
  dateKey: string | null;
  groupKey: string;
  groupName: string;
  gameName?: string | null;
  chipName?: string;
  mode: string;
  rateBps: number;
  turnoverCents: string | null;
  rebateCents: string;
}

/** 一行归到哪一天(`YYYY-MM-DD`,站点时区)。 */
export function rebateDayOf(row: Pick<RebateDetailRow, 'at' | 'dateKey' | 'mode'>, tzOffsetMin: number): string {
  if (row.mode === 'daily' && row.dateKey) return row.dateKey;
  return rebateDateKey(new Date(row.at), tzOffsetMin);
}

export interface RebateDay {
  day: string;
  /**
   * 这一天的返水合计。
   *
   * 默认 = **已加载行之和**;调用方给了 `dayTotals` 里那一天的值时用那个 ——
   * 它是服务端按**同一张事件表、同一套归属日规则**算出的**那一整天**的真值
   * (见 `rebateDetailFeed.rebateDayTotal`)。
   *
   * 为什么需要它(2026-09-12,PO 定):无限滚动那一页的**最新那一天**永远只加载了一部分
   * (那是 `completeRebateDays` 的例外分支,不渲染它首屏就是空的)。只按已加载行求和的话,
   * 玩家**第一眼看到的今日返水会偏小** —— 实测一天 200 笔的账号显示 $100,真值 $500。
   * 而"今天返了多少"恰好是他最在意的数,他看一眼就关掉了,不会滑到底。
   */
  totalCents: bigint;
  rows: RebateDetailRow[];
}

/**
 * 排序 + 按天分组 + 当日汇总。
 *
 * **先按「归哪天」排,再按时刻排** —— 只按时刻排的话,日结行会夹在第二天的实时行中间。
 *
 * `dayTotals` 给某一天的**权威合计**(分的十进制串)时,那一天用它而不用求和 ——
 * 见 `RebateDay.totalCents` 的注释。**没给的天照旧求和**,不许当成 0。
 */
export function groupRebateByDay(
  rows: readonly RebateDetailRow[],
  tzOffsetMin: number,
  dayTotals?: Readonly<Record<string, string>>,
): RebateDay[] {
  const byDay = new Map<string, RebateDay>();
  for (const r of rows) {
    const day = rebateDayOf(r, tzOffsetMin);
    const slot = byDay.get(day) ?? { day, totalCents: 0n, rows: [] };
    slot.rows.push(r);
    slot.totalCents += BigInt(r.rebateCents);
    byDay.set(day, slot);
  }
  const days = [...byDay.values()].sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
  for (const d of days) {
    d.rows.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    // 用 `in` 判「有没有给」而不是真值判断。
    // ⚠️ **诚实说明(证伪当场发现)**:值类型是 `string`,而 `'0'` 在 JS 里是 **truthy** ——
    // 所以此刻 `if (dayTotals[d.day])` 与这里**逐位等价**,单测区分不出来,
    // 这条**没有守卫钉着**(纪律 ②′:不红就不是守卫,是注释)。
    // 用 `in` 的理由是防**值类型哪天变成数字**:那时合计为 0 的那一天(整天返水被冲正掉)
    // 会被真值判断当成"没给"、退回求和,而那是一个只差一个数字的静默错误。
    // 金额过 JSON 一律字符串是本仓库的铁律(BigInt 不能序列化),所以那一天不该来 ——
    // 真来了,这一行是唯一挡住它的东西。
    if (dayTotals && d.day in dayTotals) d.totalCents = BigInt(dayTotals[d.day]);
  }
  return days;
}

/**
 * **只保留「完整的天」** —— 无限滚动那一页用(PRD §3.3)。
 *
 * 还有更早的数据没取时,最早那一天手上只有一部分行:渲染它的话,那一天的
 * 「当日 +$X」会随下滑往上跳。反过来,**渲染了就算完整**这条一成立,当日汇总
 * 就仍然是「这一天的事件求和」—— 汇总口径一个字不用改。
 *
 * 为什么「归属日 > 最早已加载行的站点日」就等于完整:归属日 D 的行,`occurredAt`
 * 都 ≥ D 当天零点(日结行的到账时刻还更晚,是 D+k 的凌晨)。而 `D > D_min` 意味着
 * D 当天零点晚于最早已加载行的时刻 —— 所以 D 的每一行都已经在手。
 * **这条不依赖日结晚几天到账**:调度停摆后补结的行(到账比归属日晚好几天)会先进
 * 内存、等滑到它那一天才显示,不漏也不跳。
 *
 * **例外:一批行全落在同一天时,照样渲染最新那一天** —— 否则首屏是空的。
 * 它缺的部分只会追加在它下面(同一天更早的时刻),所以顺序不会乱。
 *
 * ⚠️ **勘误(2026-09-12,PO 定)**:原文写「代价是它的『当日 +$X』会随下滑增长,
 * 这是 PRD 明写接受的取舍」。**那个取舍已经撤销** —— 它的真实代价不是"数字会变"
 * (标题那时已滑出屏幕),而是**玩家第一眼看到的今日返水偏小**(实测 $100 vs 真值 $500),
 * 而实时返水每笔下注一条,单天超一批是活跃玩家的常态。现在那一天的合计由服务端给权威值
 * (`dayTotals`,见 `groupRebateByDay`),**本函数的行为一个字没改**:它仍然只负责
 * "哪几天可以渲染"。
 *
 * **本函数返回的天里,只有第一天(最新那一天)可能不完整** —— 而且只在走例外分支时。
 * 这条性质是"服务端只需算一天的权威合计"的依据,由 `test/rebateDetailSpec.test.ts`
 * 的不变量用例钉住;改这里之前先看那条。
 */
export function completeRebateDays(days: readonly RebateDay[], opts: { hasMore: boolean; tzOffsetMin: number }): RebateDay[] {
  if (!opts.hasMore || days.length === 0) return [...days];
  let earliestAt: string | null = null;
  for (const d of days) for (const r of d.rows) if (earliestAt === null || r.at < earliestAt) earliestAt = r.at;
  if (earliestAt === null) return [...days];
  const dMin = rebateDateKey(new Date(earliestAt), opts.tzOffsetMin);
  const kept = days.filter((d) => d.day > dMin);
  return kept.length > 0 ? kept : [days[0]];
}

// ── 游标 ─────────────────────────────────────────────────────────────────────
// `(occurredAt, id)` keyset,**不用 offset**:offset 在「玩家一边滑、返水一边计提」
// 时会让整个列表往后错一格 —— 表现是有一条被跳过、有一条出现两次,而且只在活跃玩家
// 身上偶发。keyset 往更早翻,新进来的行落在游标之外,结构上不可能错位。

export interface RebateCursor {
  at: string;
  /**
   * `null` = **纯时刻游标**,语义是「严格早于 `at` 的行」。
   *
   * 筛选态挪窗口时要的正是这个:本批取的是 `occurredAt > 窗口下界`,下一批必须从
   * **下界本身(含)** 往前接上 —— 带 id 的话就得指定"哪个 id 之前",而下界那一刻的行
   * 这一批压根没取过。第一版拿 `'z'.repeat(32)` 当上界 id 糊过去,那是靠「cuid 不可能是
   * 32 个 z」站着的,不是理由;而写成 `gte` + 带 id 的游标会**把下界那一刻的行取两遍**。
   */
  id: string | null;
}

/** `<ISO>_<id>`,或只有 `<ISO>`(纯时刻游标)。ISO 里没有下划线,id 是 cuid(字母数字),分隔符不歧义。 */
export function encodeRebateCursor(c: RebateCursor): string {
  const iso = new Date(c.at).toISOString();
  return c.id ? `${iso}_${c.id}` : iso;
}

/**
 * 解游标。**解不出来一律返回 null = 当没传、回落第一批** ——
 * 绝不许抛(那是 500)也绝不许当成"到底了"(那是静默少半年历史)。
 * 游标是拼在地址上的字符串:刷新、分享、浏览器截断都会把它弄坏。
 */
export function decodeRebateCursor(raw: string | null | undefined): RebateCursor | null {
  if (!raw) return null;
  const i = raw.indexOf('_');
  // 没有下划线 = 纯时刻游标(只要时刻本身解得出来)。
  if (i === -1) {
    const only = new Date(raw);
    return Number.isNaN(only.getTime()) ? null : { at: only.toISOString(), id: null };
  }
  if (i === 0 || i === raw.length - 1) return null;
  const at = raw.slice(0, i);
  const id = raw.slice(i + 1);
  if (!/^[A-Za-z0-9-]{1,64}$/.test(id)) return null; // 下划线已是分隔符,不许再进 id
  const t = new Date(at);
  if (Number.isNaN(t.getTime())) return null;
  return { at: t.toISOString(), id };
}

// ── 筛选态的时间窗(PRD §3.4)─────────────────────────────────────────────────
// `payload` 上没有索引,所以「只看某个场馆」是「按 occurredAt 倒序扫索引、回表读
// payload、逐行过滤,直到凑够一批」。记录密集的场馆很快凑够(扫得少),而**一个很久
// 没玩的场馆会一路扫到底** —— 重度玩家十万行,每批都扫一遍。所以每批必须带下界。

export const REBATE_PAGE_SIZE = 40;
export const REBATE_WINDOW_DAYS = 30;
/** 一次请求内最多挪几次窗口。挪完还没凑够就返回已取到的 + 新游标,剩下的交给下一次滑动。 */
export const REBATE_WINDOW_HOPS = 3;

/** 窗口下界 = 上界往回 `days` 天。 */
export function rebateWindowLower(upper: Date, days = REBATE_WINDOW_DAYS): Date {
  return new Date(upper.getTime() - days * 86_400_000);
}
