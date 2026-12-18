'use client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CaretRightOutlined, LeftOutlined, RightOutlined } from '@/components/ui/icons';
// 角标短名走厂商注册表。**曾经这里写死 'PP'**:凡是三方游戏都打 PP 标 ——
// 接了第二家(cryptogame)之后,它的 12 款游戏全被标成竞争对手的名字,而且不报错。
// `providers.ts` 只 `import type` 本文件的类型(编译期擦除),不构成运行时循环依赖。
// 游戏卡已拆到 `GameTile.tsx`(打断与 `PagedGameGrid` 的循环引用),这里**重新导出**
// 以免既有的十几处 `from '@/components/lobby/LobbySections'` 全要改。
import { GameTile } from './GameTile';
import { PagedGameGrid } from '@/components/games/PagedGameGrid';
export { GameTile };

export interface LobbyGame {
  code: string;
  name: string;
  emoji: string;
  description: string;
  kind: 'inhouse' | 'provider';
  provider: string;
  /** 真实厂牌展示名(三方才有)。游戏卡副标题 = `vendorName ?? providerLabel(provider)`,见 GameTile。 */
  vendorName?: string | null;
  category?: string; // 三方原始分类 key(遗留,展示用 categoryLabel)
  categoryId?: string; // 服务端解析后的分类(租户覆盖→平台指派→内置默认)
  categoryLabel?: string;
  categorySort?: number;
  href: string;
  imageUrl?: string | null; // 平台/租户上传的卡片图;为空则用下方渐变+emoji 兜底
  pcImageUrl?: string | null; // 电脑游戏厅：官方本站镜像优先，上传图回退
  /** FGG 原型演示卡由服务端目录提供，不对应真实投注。 */
  prototypeDemo?: boolean;
  prototypeHue?: string;
  prototypeBadge?: 'hot' | 'new' | null;
  prototypeHeat?: string;
  /**
   * 遮罩文案(2026-08-28 用户拍板)。非空 = 这张卡**看得见但点不进去**,
   * 卡面盖一层蒙版写上它。取值由服务端的 `maskLabelOf` 算好传下来 ——
   * 组件不认识「维护中/疑似退市」这些状态,免得判定散在两处。
   */
  maskLabel?: string | null;
}

// 一个楼层 = 一行横滑。**楼层清单由服务端按租户上架数据生成**,组件不认识任何分类名 ——
// 硬编码「电子」「真人」会让自定义分类永远上不了首页(2026-07-25 阶段 3)。
export interface LobbyFloor {
  id: string;
  title: string;
  /** 标题右边的小字说明,如「近 7 天投注热度」 */
  sub?: string;
  /** 「全部 N 款 ›」的落点;不给就不显示这个链接 */
  moreHref?: string;
  moreLabel?: string;
  games: LobbyGame[];
  /** 卡片左上角角标(热门名次 / PP / 继续) */
  badges?: Record<string, string>;
  /** 强调态:最近玩过的卡片角标用主色 */
  accent?: boolean;
}

function Grid({ games, badge, loggedIn }: { games: LobbyGame[]; badge?: (g: LobbyGame) => string | undefined; loggedIn: boolean }) {
  return (
    <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8">
      {games.map((g) => <GameTile key={g.code} g={g} badge={badge?.(g)} loggedIn={loggedIn} />)}
    </div>
  );
}

/**
 * 一行横滑楼层的**外壳**:标题行 + 「全部 N 款 ›」+ 桌面左右箭头 + 横滑行。左右箭头只在桌面出现,且滑到头时自动隐藏那一侧。
 *
 * 行里放什么由调用方决定(`children`)—— 原来的 `Shelf` 放游戏卡;首页(2026-09-20)混排「主推游戏 + 厂商卡」,
 * 复用同一个外壳而不是另写一套箭头 / 边缘测量逻辑(两套必漂:一边滑到头箭头消失、另一边不消失)。
 */
export function FloorShelf({ id, title, sub, moreHref, moreLabel, count, wide, children }: {
  id?: string; title: string; sub?: string; moreHref?: string; moreLabel?: string;
  /** 宽幅卡(厂商卡 / 主推游戏卡)的行:卡宽走 `--au-shelf-w-wide`。 */
  wide?: boolean;
  /** 行里有几张卡:数量变了要重新测边缘(异步到来的内容会改变可滚动宽度)。 */
  count: number; children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState<{ left: boolean; right: boolean }>({ left: false, right: false });

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    // 1px 容差:缩放/小数宽度下 scrollLeft 到不了精确端点
    setEdge({
      left: el.scrollLeft > 1,
      right: el.scrollLeft + el.clientWidth < el.scrollWidth - 1,
    });
  }, []);

  useEffect(() => {
    measure();
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure, count]);

  const nudge = (dir: -1 | 1) => {
    const el = ref.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.round(el.clientWidth * 0.8), behavior: 'smooth' });
  };

  return (
    <section id={id} className="scroll-mt-24 space-y-1">
      <div className="flex items-center gap-2.5 px-0.5">
        <h2 className="text-base font-extrabold">{title}</h2>
        {sub && <span className="font-mono text-xs font-semibold" style={{ color: 'var(--au-sub)' }}>{sub}</span>}
        <div className="ml-auto flex items-center gap-2">
          {moreHref && (
            <Link href={moreHref} className="font-mono text-xs font-semibold transition-opacity hover:opacity-70" style={{ color: 'var(--au-tag)' }}>
              {moreLabel ?? '全部'} ›
            </Link>
          )}
          {(edge.left || edge.right) && (
            <div className="hidden gap-1 lg:flex">
              <button type="button" onClick={() => nudge(-1)} disabled={!edge.left}
                className="au-icon-btn h-6 w-6 text-xs disabled:opacity-30" aria-label={`${title} 向左`}>
                <LeftOutlined />
              </button>
              <button type="button" onClick={() => nudge(1)} disabled={!edge.right}
                className="au-icon-btn h-6 w-6 text-xs disabled:opacity-30" aria-label={`${title} 向右`}>
                <RightOutlined />
              </button>
            </div>
          )}
        </div>
      </div>
      <div ref={ref} onScroll={measure} className="au-shelf no-scrollbar" data-wide={wide ? 'true' : undefined}>
        {children}
      </div>
    </section>
  );
}

/** 游戏卡楼层:一厅一行。 */
function Shelf({ floor, loggedIn }: { floor: LobbyFloor; loggedIn: boolean }) {
  return (
    <FloorShelf id={floor.id} title={floor.title} sub={floor.sub} moreHref={floor.moreHref} moreLabel={floor.moreLabel} count={floor.games.length}>
      {floor.games.map((g) => (
        <GameTile key={g.code} g={g} badge={floor.badges?.[g.code]} accent={floor.accent} loggedIn={loggedIn} />
      ))}
    </FloorShelf>
  );
}

// 大厅楼层区。楼层清单由服务端算好传进来(见 src/app/page.tsx),
// 这里只负责渲染 + 接管搜索:监听顶栏 `lobby:search`,有关键字时整片换成扁平结果网格。
//
// ── 2026-08-14:搜索改走服务端 ────────────────────────────────────────────
// 原来这里收一个 `all`(**整份目录**)在浏览器里 filter —— 1000 款游戏时首页要下发
// 665KB,而玩家首屏看得见的只有几十款。现在只收一个 `total`(用来判空态),
// 搜索交给 `PagedGameGrid` 走接口。搜索范围是**全站**(用户 2026-08-14 拍板):
// 玩家在首页搜什么都该搜得到。
export function LobbySections({ floors, total, loggedIn }: { floors: LobbyFloor[]; total: number; loggedIn: boolean }) {
  const [q, setQ] = useState('');

  useEffect(() => {
    const onSearch = (e: Event) => setQ(((e as CustomEvent).detail as string) ?? '');
    window.addEventListener('lobby:search', onSearch);
    return () => window.removeEventListener('lobby:search', onSearch);
  }, []);

  const query = q.trim();

  if (query) {
    return (
      <section id="games" className="scroll-mt-24 space-y-3">
        <h2 className="text-base font-extrabold">搜索“{query}”</h2>
        <PagedGameGrid q={query} emptyText="没有匹配的游戏,换个关键字试试" loggedIn={loggedIn} />
      </section>
    );
  }

  if (total === 0) {
    return (
      <section id="games" className="glass scroll-mt-24 rounded-2xl px-5 py-10 text-center text-sm" style={{ color: 'var(--au-sub)' }}>
        该平台暂未上架游戏,敬请期待
      </section>
    );
  }

  return (
    <div id="games" className="scroll-mt-24 space-y-5">
      {floors.map((f) => <Shelf key={f.id} floor={f} loggedIn={loggedIn} />)}
    </div>
  );
}
