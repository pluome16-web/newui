/**
 * 游戏浏览的**口径层**(纯函数,无 IO —— 单测可以直接喂数据跑)。
 *
 * ── 为什么要有这一层 ──────────────────────────────────────────────────────
 * 2026-08-14 千款游戏压测查出:玩家端把**整份目录**塞进页面给客户端做搜索和铺网格 ——
 * 1000 款时首页要下发 665KB、游戏厅 1.41MB。改成服务端搜索 + 分页之后,
 * 「这款游戏属不属于这个厅」「这款游戏匹不匹配关键字」这两条判定会出现在**三个地方**:
 * 左树的计数、右网格的当前页、以及新的浏览接口。
 *
 * 各写一遍的形态是**左树说「老虎机 128 款」、右边翻到底只有 126 款**,
 * 而三处代码单看都对。所以判定收在这里一份,那三处都调它。
 *
 * 这也是「口径要抽成能真跑的纯函数」那条纪律:grep 能证明某个符号出现过,
 * 永远证明不了它此刻筛的是什么。
 */
import type { LobbyGame } from '@/components/lobby/LobbySections';
import { categoryOf } from '@/app/games/categories';
import { PROV_PREFIX, PROMOTED_VENDORS } from '@/app/games/providers';

/** 「全部游戏」这个厅的 id。**单源在这里** —— 服务端页、客户端组件、接口都从这里取。 */
export const ALL_HALL = '__all__';

/**
 * 每页多少款。
 *
 * 60 = 桌面 6 列 × 10 行,首屏之外还留了一屏多的余量 —— 玩家滑到底之前下一页通常已经到了。
 * 调小会让「加载更多」出现得过于频繁,调大就退回到本次要修的那个问题(一次性下发太多)。
 */
export const BROWSE_PAGE_SIZE = 60;

/** 搜索至少要几个字符才发请求。1 个字符在千款目录下几乎等于全量,既慢又没用。 */
export const SEARCH_MIN_LEN = 2;

/**
 * 关键字匹配。**名称或代码包含即算命中**,大小写不敏感。
 *
 * 与改造前客户端那份完全一致 —— 这次只是把它从浏览器搬到服务端,不趁机改判据:
 * 搜索结果集悄悄变了,玩家只会以为「以前搜得到的游戏没有了」。
 */
export function matchesQuery(g: Pick<LobbyGame, 'name' | 'code'>, q: string): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return false;
  return g.name.toLowerCase().includes(needle) || g.code.toLowerCase().includes(needle);
}

/**
 * 这款游戏属不属于这个厅。三种厅:全部 / 厂商厅(`prov:` 前缀)/ 分类厅。
 *
 * 厂商厅只收三方游戏 —— 自研游戏没有厂商维度,漏了这个条件的话
 * 自研游戏会在每个厂商厅里各出现一次。
 */
/** 自建二级在 hall/sub 词汇里的前缀。与 `prov:` 同理:**必须带前缀** ——
 *  不带的话某天有人建的二级 id 撞上一级分类 id,两个厅会互相点亮。 */
export const SUB_PREFIX = 'sub:';

export function inHall(g: Pick<LobbyGame, 'categoryId' | 'kind' | 'provider'> & { subCatId?: string | null }, hall: string): boolean {
  if (hall === ALL_HALL) return true;
  if (hall.startsWith(PROV_PREFIX)) {
    return g.kind === 'provider' && g.provider === hall.slice(PROV_PREFIX.length);
  }
  // 自建二级(2026-08-28):成员关系是手工指派的,直接比 id。
  if (hall.startsWith(SUB_PREFIX)) return (g.subCatId ?? '') === hall.slice(SUB_PREFIX.length);
  return categoryOf(g) === hall;
}

/**
 * 左树里的一个「厅」。**放在纯层而不是取数层**:客户端组件要用这个类型,
 * 而取数层带 `server-only` —— 客户端组件的 import 闭包里出现它,`next build` 会直接失败,
 * 且 typecheck 与单测全绿(2026-08-05 一次生产停机换来的判据,守卫在 clientBundleSafety)。
 */
export interface HallDef {
  id: string;
  label: string;
  /** 该厅有多少款(**全量计数**,不是本页条数)—— 左树显示它。 */
  count: number;
  /** 分类厅的 emoji;厂商厅为 null(界面用统一的厂商图标)。 */
  emoji: string | null;
  kind: 'all' | 'category' | 'provider';
  /** 竖条图标键:分类厅 = 该分类的稳定 key(`egame` / `live` …;运营自建分类没有 key → null,界面给通用图标);全部 / 厂商厅为 null。 */
  iconKey: string | null;
}

export interface BrowseSlice<T> {
  items: T[];
  /** 命中总数(不是本页条数)—— 界面要显示「共 N 款」,分页之后它必须由服务端给。 */
  total: number;
  /** 下一页从第几条开始;`null` = 没有下一页。界面据此决定还显不显示「加载更多」。 */
  nextOffset: number | null;
}

/**
 * 按厅 + 关键字筛出一页。
 *
 * **`q` 非空时忽略 `hall`** —— 用户拍板「搜索是全站搜,不受当前所在厅限制」(2026-08-14):
 * 玩家在「老虎机」厅里搜一个真人游戏也要搜得到,否则他会以为平台没有这款。
 *
 * `offset` 越界返回空页而不是报错:玩家连点两次「加载更多」时,第二次可能已经越界,
 * 报错会在界面上变成一条没头没尾的错误提示,而正确的表现是「没有更多了」。
 */
export function browseSlice<T extends Pick<LobbyGame, 'name' | 'code' | 'categoryId' | 'kind' | 'provider'>>(
  games: T[],
  opts: { hall?: string; q?: string; sub?: string; offset?: number; limit?: number },
): BrowseSlice<T> {
  const q = (opts.q ?? '').trim();
  const hall = opts.hall ?? ALL_HALL;
  // 二级筛选(2026-08-17 厂商×分类交叉):sub 用**与 hall 同一套词汇**(`prov:X` 或分类 id),
  // 判定直接复用 inHall 做合取 —— 不新造第二种判定,左树计数/胶囊计数/网格永远同口径。
  const sub = (opts.sub ?? '').trim();
  const offset = Math.max(0, Math.trunc(opts.offset ?? 0));
  const limit = Math.max(1, Math.trunc(opts.limit ?? BROWSE_PAGE_SIZE));

  const hits = q.length >= SEARCH_MIN_LEN
    // 搜索是全站搜(2026-08-14 用户拍板),hall 与 sub 都不参与
    ? games.filter((g) => matchesQuery(g, q))
    // 关键字太短(含空)时不做搜索,退回按厅浏览 —— 而不是返回空列表。
    // 返回空的话,玩家在搜索框里打第一个字母的瞬间整页会闪成「没有匹配」。
    : games.filter((g) => inHall(g, hall) && (!sub || inHall(g, sub)));

  const items = hits.slice(offset, offset + limit);
  const consumed = offset + items.length;
  return { items, total: hits.length, nextOffset: consumed < hits.length ? consumed : null };
}

/** 厅内二级胶囊的一项。label 由取数层从注册表/分类清单解析(本层无 IO 不碰注册表)。 */
export interface SubChip { id: string; label: string; count: number }

/**
 * 当前厅的二级维度该切哪把刀:分类厅(与「全部」)里切**厂商**,厂商厅里切**分类**。
 * 计数用同一个 inHall 合取 —— 与网格必然一致(胶囊说 671、点进去 669 的形态在这里堵死)。
 * 返回的是 `{id, count}`,label 留给取数层补(厂商名注册表在客户端安全模块里)。
 */
export function subChipCounts(
  games: Array<Pick<LobbyGame, 'categoryId' | 'kind' | 'provider' | 'name' | 'code'> & { subCatId?: string | null }>,
  hall: string,
): Array<{ id: string; count: number }> {
  const inThisHall = games.filter((g) => inHall(g, hall));
  const byId = new Map<string, number>();
  if (hall.startsWith(PROV_PREFIX)) {
    // 厂商厅 → 按分类切
    for (const g of inThisHall) {
      const cat = categoryOf(g);
      if (cat) byId.set(cat, (byId.get(cat) ?? 0) + 1);
    }
  } else {
    // 分类厅 / 全部 → 按厂商切(自研游戏没有厂商维度,不进胶囊;点了厂商它们自然被筛掉)。
    // 已提升为一级分类的供应商同样不进胶囊(PROMOTED_VENDORS 单源)—— 它已经有自己的厅了。
    //
    // **自建二级与厂商同处一行胶囊**(2026-08-28):对玩家来说它们是同一件事 ——
    // 「在这个厅里再切一刀」。分成两行的话玩家要学两套交互,而它们的作用完全一样。
    for (const g of inThisHall) {
      if (g.subCatId) {
        const id = `${SUB_PREFIX}${g.subCatId}`;
        byId.set(id, (byId.get(id) ?? 0) + 1);
      }
      if (g.kind === 'provider' && g.provider && !PROMOTED_VENDORS.has(g.provider)) {
        const id = `${PROV_PREFIX}${g.provider}`;
        byId.set(id, (byId.get(id) ?? 0) + 1);
      }
    }
  }
  return [...byId.entries()].map(([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count);
}
