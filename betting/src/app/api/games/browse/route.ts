import { resolveTenant } from '@/lib/tenant';
import { jsonOk } from '@/lib/api';
import { browseGames } from '@/lib/gameBrowse';
import { BROWSE_PAGE_SIZE } from '@/lib/gameBrowseSpec';

// 玩家端游戏浏览的**取数接口**:搜索 + 「加载更多」都走它(2026-08-14)。
//
// 改造前玩家端把整份目录塞进页面自己筛,1000 款时首页 665KB、游戏厅 1.41MB。
// 现在页面只直出首屏那一页,其余按需取。
//
// ## 租户作用域
// 这是**公开页面**用的接口(大厅不需要登录),所以租户按 `Host` 解析 —— 与大厅页同源。
// **绝不从查询串取 tenantId**:那等于让任何人翻别家租户的目录(隔离红线)。
//
// ## 为什么不做鉴权
// 返回的是玩家在大厅里本来就看得见的东西(已上架 + 已授权的游戏),没有任何私有数据。
// 加登录闸反而会让未登录访客的大厅搜索直接坏掉。

export const dynamic = 'force-dynamic';

/** 单次最多取多少 —— 挡住 `?limit=99999` 把整份目录一次拉走(那就白改了)。 */
const MAX_LIMIT = 120;

export async function GET(req: Request) {
  const tenant = await resolveTenant();
  // 解析不到租户(域名没配)时返回空页而不是报错:大厅本来就会显示「暂未上架」,
  // 这里抛错只会让页面多出一条玩家看不懂的红字。
  if (!tenant) return jsonOk({ items: [], total: 0, nextOffset: null });

  const sp = new URL(req.url).searchParams;
  const num = (key: string, dflt: number) => {
    const v = Number(sp.get(key));
    return Number.isFinite(v) ? v : dflt;
  };

  return jsonOk(await browseGames(tenant.id, {
    hall: sp.get('hall') ?? undefined,
    q: sp.get('q') ?? undefined,
    sub: sp.get('sub') ?? undefined,
    offset: num('offset', 0),
    limit: Math.min(MAX_LIMIT, num('limit', BROWSE_PAGE_SIZE)),
  }));
}
