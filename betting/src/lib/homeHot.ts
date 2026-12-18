import 'server-only';
import { prisma } from './prisma';
import { HOME_HOT_MIN } from './homePageSpec';

// 首页「热门」楼层的**热度榜**(2026-09-20,PO 追加)。**只读,没有任何写入。**
//
// ── 口径 ─────────────────────────────────────────────────────────────────────
// 热度 = 一段时间窗内这个租户**各游戏的投注笔数**(仓库里已有先例:楼层的「近 7 天投注热度」)。
// 与「最近玩过」同样是**三个投注来源**都要数,漏一个就是「某一类游戏永远上不了榜」而不报错:
// 自研游戏写 `GameRound`,三方游戏(老虎机等)只写 `ProviderTransaction`(只认 BET,WIN / REFUND 是同一局的后续),
// 六合彩写 `LotteryBet`。守卫 `test/homePageWiring.test.ts` 钉住三源都在。
//
// ── 窗口梯度 ─────────────────────────────────────────────────────────────────
// 先看近 7 天;不足 `HOME_HOT_MIN` 款有投注就放宽到 30 天、再到 90 天(冷清的租户 7 天里可能只有一两款有人玩)。
// 放宽后仍不足不再往下补 —— 由纯层用运营勾的「首页主推」补位并写明「主推」,不在这里造数据。
//
// ── 接受的风险(登记,不是漏了)────────────────────────────────────────────────
//  · `ProviderTransaction` 没有 `(tenantId, createdAt)` 索引:三方交易量大了以后,这里的按时间窗分组会随之变慢。
//    缓解 = 下面的进程内缓存(每租户 10 分钟一次,榜单本来就不需要实时)与窗口只走一次梯度;
//    **没有擅自加索引**(加索引是 schema 改动,该在有真实量级之后按 bench 曲线定 —— 见 change-discipline「规模」一行)。
//    建议在三方交易上量之前加 `(tenantId, createdAt)` 索引,或改成定时预聚合。
//  · 缓存在进程内:多实例各算各的,榜单最多差一个 TTL,可接受(它不涉及任何资金判定)。
//  · 按投注笔数而不是按人数:机器人 / 单个高频玩家能刷榜。热门楼层是展示位不是发奖依据,可接受;
//    真要防刷应改成按去重玩家数,那需要原生 SQL(`COUNT(DISTINCT userId)`),要过 `rawSqlTenantScopes` 登记,这一版不做。

const WINDOW_DAYS = [7, 30, 90] as const;
const TTL_MS = 10 * 60 * 1000;
/** 榜单最多留多少个 code:纯层还要滤掉目录里没有的 / 遮罩的 / 被首页隐藏厅里的,留有余量。 */
const KEEP = 40;

const cache = new Map<string, { at: number; codes: string[] }>();

async function countsSince(tenantId: string, since: Date): Promise<Map<string, number>> {
  const [rounds, provider, lottery] = await Promise.all([
    prisma.gameRound.groupBy({ by: ['game'], where: { tenantId, createdAt: { gte: since } }, _count: { _all: true } }),
    prisma.providerTransaction.groupBy({
      by: ['gameCode'], where: { tenantId, type: 'BET', gameCode: { not: null }, createdAt: { gte: since } }, _count: { _all: true },
    }),
    prisma.lotteryBet.groupBy({ by: ['lotteryCode'], where: { tenantId, createdAt: { gte: since } }, _count: { _all: true } }),
  ]);
  const m = new Map<string, number>();
  const add = (code: string | null, n: number) => { if (code) m.set(code, (m.get(code) ?? 0) + n); };
  for (const r of rounds) add(r.game, r._count._all);
  for (const r of provider) add(r.gameCode, r._count._all);
  for (const r of lottery) add(r.lotteryCode, r._count._all);
  return m;
}

/** 热度倒序的游戏 code(同热度按 code 排,保证顺序稳定)。无投注 = 空数组。 */
export async function hotGameCodes(tenantId: string, now: Date = new Date()): Promise<string[]> {
  const hit = cache.get(tenantId);
  if (hit && now.getTime() - hit.at < TTL_MS) return hit.codes;

  let counts = new Map<string, number>();
  for (const days of WINDOW_DAYS) {
    counts = await countsSince(tenantId, new Date(now.getTime() - days * 24 * 3600 * 1000));
    if (counts.size >= HOME_HOT_MIN) break;
  }
  const codes = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, KEEP)
    .map(([code]) => code);
  cache.set(tenantId, { at: now.getTime(), codes });
  return codes;
}

/** 只给 E2E 用:同一个进程里先取过一次榜再造投注数据,不清缓存就读到十分钟前的空榜。 */
export function _clearHotCacheForTest(): void {
  cache.clear();
}
