// 业务明细(GameRound / LotteryBet / MiniGameRound)的保留口径(§3.4③,2026-08-26)。
// 无 IO 纯模块:窗口与保留期是**口径**,归档任务、玩家文案守卫、单测三处共用 ——
// 各写一个数的话,玩家页承诺 90 天而归档按别的数删,承诺就成了谎话。
//
// ── 两个数的关系(别改反)──────────────────────────────────────────────────
// · VERIFY_WINDOW_DAYS = 对玩家**公开承诺**的可证明公平验证窗口(产品口径,
//   2026-08-26 用户定 90 天)。玩家公平性弹窗里写的就是这个数。
// · DETAIL_RETENTION_DAYS = 实际保留期。必须 ≥ 窗口(test/detailRetention 钉住),
//   取 2 倍留对账/客诉余量 —— 承诺的是下限,不是"到点必删"。
//
// 改窗口 = 改对玩家的承诺,先过产品;改保留期只要不小于窗口,是工程自由度。

export const VERIFY_WINDOW_DAYS = 90;
export const DETAIL_RETENTION_DAYS = 180;

/** 归档删除线:早于它的**终态**明细行可删。 */
export function retentionCutoff(now: Date): Date {
  return new Date(now.getTime() - DETAIL_RETENTION_DAYS * 24 * 3_600_000);
}
