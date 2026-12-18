import { adminScope } from '@/lib/adminScope';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { catalogMeta } from '@/lib/games';
import { subCatOfGames } from '@/lib/gameVendors';
import {
  adminGamePage, categoryCounts, providerCounts, sourceCounts, gameStateCounts, subCounts,
  type AdminGameStatus,
} from '@/lib/adminGameListSpec';
import type { GameStateFilter } from '@/lib/gameStateSpec';

// 平台侧「游戏目录(全平台)」的分页取数(2026-08-14)。
//
// 平台页原来把整份目录当服务端 prop 直接塞进客户端组件,1025 款时一次全渲染。
// 现在与租户侧同一套口径(`adminGameListSpec`)——**筛选与切页只有一份实现**,
// 各写一遍的形态是两边翻页翻出不同的结果集,而两处代码单看都对。
//
// **只有平台侧能读**:这是全平台目录,不属于任何租户。租户看自己的走 `/api/admin/games`。
// 「上架状态」筛选在这里没有意义(目录没有上架这回事),口径层会把它当 `all`。

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const { isPlatform } = await adminScope('tenants.manage');
    if (!isPlatform) return jsonError('仅平台侧可查看全平台游戏目录', 403);

    // **必须带 includeHidden**:被停用或被对方下架的游戏要留在后台列表里 ——
    // 不带的话它们从这一页消失,运营再也点不回来(2026-08-28 加状态位时第一个撞到的坑)。
    const games = await catalogMeta(undefined, { includeHidden: true });
    // 二级归属**先取好再筛**:筛选判定要用它,而它按侧算(平台侧 = 平台指派)。
    const subOf = await subCatOfGames(null, games);
    const sp = new URL(req.url).searchParams;
    const num = (k: string) => { const v = Number(sp.get(k)); return Number.isFinite(v) ? v : undefined; };
    const filter = {
      q: sp.get('q') ?? undefined,
      category: sp.get('category') ?? undefined,
      // 一级(来源)/ 二级(厂商)。**与租户详情的「游戏授权」Tab 同一套口径** ——
      // 那边 2366 行靠这两级才变得能翻,这一页原来连搜索框都没有(119 页,只能一页页点)。
      source: sp.get('source') ?? undefined,
      provider: sp.get('provider') ?? undefined,
      status: (sp.get('status') as AdminGameStatus | null) ?? undefined,
      state: (sp.get('state') as GameStateFilter | null) ?? undefined,
      // 二级分类:自建二级 id 或 `v:厂商key`(口径见 adminGameListSpec.sub)。
      sub: sp.get('sub') ?? undefined,
      page: num('page'),
      pageSize: num('pageSize'),
    };
    const page = adminGamePage(games, filter, subOf);
    return jsonOk({
      games: page.items, total: page.total, page: page.page, pageSize: page.pageSize,
      // 分类下拉的计数**按全集算**,不是本页 —— 按本页算会写成「老虎机(20)」而实际 257 款。
      categoryCounts: categoryCounts(games, filter, subOf),
      // 两轴聚合:下拉选项的计数与概况条都吃它。**各自不含自己那一维**
      // (选了 EliteHubz 之后其它来源的数还要看得见),口径写在 adminGameListSpec。
      // 平台目录没有「授权」这回事,所以每格的 `denied` 恒为 0 —— 前端据此不渲染那半句。
      sourceCounts: sourceCounts(games, filter, subOf),
      // 状态各档的计数:概况条那一格与状态下拉都吃它。
      stateCounts: gameStateCounts(games, filter, subOf),
      providerCounts: providerCounts(games, filter, subOf),
      // 二级下拉的选项与计数。key 就是筛选值本身(前缀已拼好),前端不再拼一次。
      subCounts: subCounts(games, filter, subOf),
      catalogTotal: games.length,
      // 游戏码 → 自建二级 id(平台侧的指派)。列表的「二级分类」列靠它回显 ——
      // 整张 map 一起回(成员总量很小),不按页切:按页切的话跨页勾选的回显会缺一半。
      // `games` 一起传:二级只在它挂着的那个一级下才算数(见 subCatOfGames)。
      subCatByGame: subOf,
    });
  } catch (e) {
    return handleError(e);
  }
}
