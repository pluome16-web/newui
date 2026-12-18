import 'server-only';
import { prisma } from './prisma';

// 首页「最近玩过」楼层的数据源。**只读,没有任何写入。**
//
// ## ⚠️ 三个来源,漏一个就是「玩过却不显示」
//
// 与「我的数据」统计同一个陷阱(见 playerStats.ts):自研游戏写 `GameRound`,
// **三方游戏(老虎机等)根本不写 GameRound,只写 `ProviderTransaction`**,
// 六合彩写 `LotteryBet`。只查 GameRound 的话,一个只玩老虎机的玩家永远看不到这一层 ——
// 不报错,楼层就是空的,而空了我们又刻意不渲染,所以连"缺了什么"都看不出来。
// `test/lobbyFloors.test.ts` 钉住「三源都在」,删掉任一源即红。
//
// 取的是**最近一次投注时间**,不是次数:这一层解决的是「接着玩」,不是排行榜。

export interface RecentGameRef {
  /** 游戏目录里的 code;彩票是 lotteryCode(hk6) */
  code: string;
  /** 最近一次投注时间 —— 排序依据,同时用于卡片上的「2 小时前」 */
  at: Date;
}

/** 每源各取这么多条原始记录参与合并 —— 够去重出 LIMIT 个不同游戏即可 */
const SCAN = 60;
const LIMIT = 10;

/**
 * 该玩家最近玩过的游戏,按最近投注时间倒序去重,最多 `LIMIT` 个。
 * 未登录由调用方判断(不传 userId 就别调);无记录返回空数组 —— 调用方据此**整层不渲染**。
 */
export async function recentGames(tenantId: string, userId: string): Promise<RecentGameRef[]> {
  const scope = { tenantId, userId };

  const [rounds, provider, lottery] = await Promise.all([
    // ① 自研游戏
    prisma.gameRound.findMany({
      where: scope, select: { game: true, createdAt: true },
      // 行尾注释承重:硬截断登记表按「这一行」认命中,三行字面相同就分不出谁是谁(`test/scaleGuard.test.ts`)
      orderBy: { createdAt: 'desc' }, take: SCAN, // ① 自研
    }),
    // ② 三方游戏:只认 BET(WIN/REFUND 是同一局的后续,时间会晚于下注但不代表"又玩了一次")
    prisma.providerTransaction.findMany({
      where: { ...scope, type: 'BET', gameCode: { not: null } },
      select: { gameCode: true, createdAt: true },
      orderBy: { createdAt: 'desc' }, take: SCAN, // ② 三方
    }),
    // ③ 六合彩
    prisma.lotteryBet.findMany({
      where: scope, select: { lotteryCode: true, createdAt: true },
      orderBy: { createdAt: 'desc' }, take: SCAN, // ③ 六合彩
    }),
  ]);

  const all: RecentGameRef[] = [
    ...rounds.map((r) => ({ code: r.game, at: r.createdAt })),
    ...provider.map((p) => ({ code: p.gameCode as string, at: p.createdAt })),
    ...lottery.map((l) => ({ code: l.lotteryCode, at: l.createdAt })),
  ];

  return dedupeByCode(all).slice(0, LIMIT);
}

/**
 * 按 code 去重、保留每个 code 最近的一次,整体按时间倒序。
 * 纯函数,单测直接打这里(`test/recentGames.test.ts`)。
 */
export function dedupeByCode(rows: RecentGameRef[]): RecentGameRef[] {
  const latest = new Map<string, Date>();
  for (const r of rows) {
    const cur = latest.get(r.code);
    if (!cur || r.at > cur) latest.set(r.code, r.at);
  }
  return [...latest.entries()]
    .map(([code, at]) => ({ code, at }))
    .sort((a, b) => b.at.getTime() - a.at.getTime());
}
