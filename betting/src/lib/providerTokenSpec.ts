/**
 * 三方游戏**启动令牌票期**的判定口径(纯函数、无 IO、无 `server-only`,单测直接喂数据跑;
 * 出口是 `providerGames.mintLaunchToken`)。
 *
 * 2026-09-06(T10,PRD §3.5)抽出来。此前这个 TTL 是 `providerGames.ts` 里一个私有常量,
 * 而那个文件带 `server-only`(引用链上有 prisma)—— 单测 import 即整个文件中止,
 * 于是「票期算得对不对」这件事**一条断言都没有**(纪律 ②ᶜ:写了跑不起来的测试与没写是同一回事)。
 *
 * ── `notAfter` 是什么(T10 新增)────────────────────────────────────────────
 * 「这枚票**无论如何**不许活过这个时刻」。EliteHubz 的 `/refreshtoken` 用它把新票的有效期
 * 压到**玩家自己那条浏览器会话**的到期时刻以内:
 * 玩家已经登出 / 会话到期,而游戏里那枚票还活着的话,对方仍能拿它继续认身份、继续扣钱 ——
 * 「退出登录」在三方厅里就成了一句空话。
 *
 * 留空 = 不封顶(启动时铸票走的就是这条:那一刻玩家刚从我方页面点进去,会话必然新鲜)。
 */

/** 启动令牌默认票期。**唯一定义**;`mintLaunchToken` 与本层共用,不许在别处再写一个数。 */
export const LAUNCH_TOKEN_TTL_MS = 60 * 60 * 1000; // 1h

/**
 * 这枚票的到期时刻 = `min(现在 + 默认票期, notAfter)`。
 *
 * 两条口径:
 * ① **只会更早,不会更晚** —— `notAfter` 比默认票期还晚时它不生效(那是「会话还有 29 天」的常态,
 *    票没有理由因此活满 29 天);
 * ② **`notAfter` 已经过去时,算出来的就是一个已过期的时刻**,不夹到「现在」。
 *    调用方要拿「会话还有效吗」当一道**独立的闸**先判掉(EliteHubz 那条回 203 会话失效);
 *    在这里夹一下的话,一枚「零秒有效」的票会被当成签发成功递给对方,而对方下一次调用才发现它过期,
 *    表现是玩家莫名其妙被踢 —— 拒绝要在拒绝的地方说出口,不在这里悄悄兜。
 */
export function launchTokenExpiresAt(
  nowMs: number,
  notAfter?: Date | null,
  ttlMs: number = LAUNCH_TOKEN_TTL_MS,
): Date {
  const base = nowMs + ttlMs;
  const cap = notAfter ? notAfter.getTime() : null;
  return new Date(cap !== null && cap < base ? cap : base);
}
