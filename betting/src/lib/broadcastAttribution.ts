// 群发效果归因的**口径层**(PRD 2026-08-02-broadcast-attribution)· 纯函数,无 IO。
//
// ── 为什么口径要单独成层 ──────────────────────────────────────────────────
// 这个功能零写入、零账本,唯一的正确性风险是**数字算得出来、但算的不是想问的那件事**。
// 那种错不报警、不崩,只会让运营据此加大或砍掉群发。抽进纯模块才能把断言写在行为上
// (与 `cashbackPeriods.ts` / `analyticsSpec.ts` 同一模式)。
//
// ── 这个模块守着两条最容易做错的口径 ──────────────────────────────────────
// ① **窗口锚在批次发出的那个时刻上,永不移动**。锚在"今天"这类滚动量上正是 #219 那个
//    P0 的成因(周期键每天前移、窗口重叠、同一笔亏损被返 7 次)。
// ② **已读窗与充值窗必须同宽**。原稿只给充值定了窗、已读没定,结果是两个指标永远不会
//    同时稳定:一批标着「已结束」,它的已读率明天还在涨(第三轮审查查出)。

/** 归因窗口天数(2026-08-02 产品定)。**已读与充值共用它,SQL 与 JS 也共用它**。 */
export const ATTRIBUTION_WINDOW_DAYS = 7;

/** 归因窗口:批次发出后 7×24 小时。**已读与充值共用这一个常量**。 */
export const ATTRIBUTION_WINDOW_MS = ATTRIBUTION_WINDOW_DAYS * 86_400_000;

/**
 * 给 SQL 用的 interval 字面量。**从同一个天数派生,不手写第二个 '7 days'** ——
 * 手写的话,改窗口时会只改一处,而两处不一致的表现是:界面说"已结束"、
 * 而 SQL 还在往里算(或反过来),**没有任何东西会报错**。
 * `test/broadcastAttribution.test.ts` 钉住两者同源。
 */
export const ATTRIBUTION_WINDOW_SQL = `${ATTRIBUTION_WINDOW_DAYS} days`;

export interface Window { from: Date; to: Date }

/**
 * 某一批的归因窗口:`(批次时刻, 批次时刻 + 7天]`。
 *
 * 左开右闭:批次发出的那一瞬间不算(那时信还没送到),第 7 天整点算。
 */
export function batchWindow(batchAt: Date): Window {
  return { from: batchAt, to: new Date(batchAt.getTime() + ATTRIBUTION_WINDOW_MS) };
}

/** 事件是否落在窗口内(左开右闭)。 */
export function inWindow(at: Date, w: Window): boolean {
  const t = at.getTime();
  return t > w.from.getTime() && t <= w.to.getTime();
}

/**
 * 已读者档的充值窗口:`(该人的已读时刻, 批次时刻 + 7天]`。
 *
 * **左端是每个人各自的已读时刻,不是批次时刻** —— 有人先充值、几小时后才顺手点开消息,
 * 那笔钱不是消息带来的,算进去就是自己骗自己(第二轮审查查出)。
 * 右端仍是批次窗的右端(不因为读得晚就延长窗口)。
 */
export function readerWindow(batchAt: Date, readAt: Date): Window {
  return { from: readAt, to: new Date(batchAt.getTime() + ATTRIBUTION_WINDOW_MS) };
}

export type BatchPhase = 'collecting' | 'closed';

export interface BatchStatus {
  phase: BatchPhase;
  /** 还剩几天(向上取整,至少 1);已结束时为 0。**要显示出来** —— 让人知道这个数字还会变。 */
  daysLeft: number;
}

/**
 * 批次处于「统计中」还是「已结束」。
 *
 * **必须显式区分**:否则运营会拿一个还在涨的数字,去和一个已经固定的数字比较,
 * 而两者根本不可比。
 */
export function batchStatus(batchAt: Date, now = new Date()): BatchStatus {
  const end = batchAt.getTime() + ATTRIBUTION_WINDOW_MS;
  if (now.getTime() >= end) return { phase: 'closed', daysLeft: 0 };
  return { phase: 'collecting', daysLeft: Math.max(1, Math.ceil((end - now.getTime()) / 86_400_000)) };
}

/**
 * 比率。**分母为 0 时返回 null,不是 0** ——
 * 「0%」和「没有分母」是两件事:前者是"发了没人读",后者是"这批一个人都没圈到"。
 * 混成同一个 0% 会让运营对着一个不存在的问题排查。
 */
export function ratio(numerator: number, denominator: number): number | null {
  if (!Number.isFinite(denominator) || denominator <= 0) return null;
  return numerator / denominator;
}

/** 界面上那句**必须出现**的限制说明(没有对照组 ⇒ 不能宣称因果)。 */
export const NOT_CAUSAL_NOTE =
  '这是「发出之后发生了什么」,不是「群发带来了什么」。没有对照组,无法区分自然发生的充值。';

/** 已读者与未读者对比时的偏差说明 —— 它不是随机对照,不能当 A/B 结果用。 */
export const READER_BIAS_NOTE =
  '已读者与收件人整体的差值只能参考:会打开消息的玩家本来就更活跃,这不是随机对照。';
