'use client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { GameTile, type LobbyGame } from '@/components/lobby/LobbySections';
import { PcGameCard } from '@/components/lobby/GameTile';
import { ALL_HALL, BROWSE_PAGE_SIZE, type BrowseSlice } from '@/lib/gameBrowseSpec';

// 分页游戏网格 —— **首页搜索结果**与**游戏厅**共用这一个组件(2026-08-14)。
//
// 收成一份的理由不是省代码,是这两处**必须表现一致**:改造前它们各写了一遍
// 「filter → 铺网格」,连空态文案都是复制的。分页之后要维护的东西多了一倍
// (请求中 / 还有没有下一页 / 出错了怎么办 / 自动加载兜底),各写一遍必然漂。
//
// ## 两条承重约定
//
// ① **自动加载必须留一个可点的兜底。** `IntersectionObserver` 在某些环境里根本不回调
//    (2026-07-26 实测:无头窗格里对视口内元素建观察者,回调一次都不来)。只做自动加载的话,
//    那些环境下列表**永远停在第一页且零提示** —— 玩家只会以为「就这么多」。
//    所以「加载更多」是一个**真按钮**,自动与手动共用同一个 `loadMore`。
// ② **失败要说出来。** 静默失败是最坏形态:玩家点了没反应,不知道是没有了还是坏了。

export interface PagedGameGridProps {
  /** 当前厅;搜索时忽略(接口那边是全站搜)。 */
  hall?: string;
  /** 厅内二级筛选(厂商×分类交叉,词汇与 hall 同源:`prov:X` 或分类 id);搜索时同样忽略。 */
  sub?: string;
  /** 搜索关键字;非空即进搜索态。 */
  q?: string;
  /** 服务端直出的首屏那一页。不给则挂载后自己取(搜索就是这种情形)。 */
  initial?: BrowseSlice<LobbyGame> | null;
  /** 一款都没有时显示的话。 */
  emptyText: string;
  /** 当前玩家是否已登录,透传给 `GameTile`——未登录点卡片要弹登录框而不是跳转。 */
  loggedIn: boolean;
  /** `hall` = 游戏厅那一档卡(手机上名字放到封面外,见 `GameTile`);首页搜索继续用全站默认卡。 */
  tileVariant?: 'default' | 'hall';
  /**
   * 命中总数变化时回报(电脑端游戏厅搜索态的小计行「全站结果 N 款」要用它,PRD 2026-09-23-pc-nfgg-desktop)。
   * 只是把本组件已有的 `total` 递出去,不改取数。
   */
  onTotal?: (total: number) => void;
}

interface State {
  items: LobbyGame[];
  total: number;
  nextOffset: number | null;
  loading: boolean;
  error: string | null;
}

const EMPTY: State = { items: [], total: 0, nextOffset: 0, loading: true, error: null };
const PC_VISIBLE_STEP = 20;

function fromSlice(s: BrowseSlice<LobbyGame>): State {
  return { items: s.items, total: s.total, nextOffset: s.nextOffset, loading: false, error: null };
}

export function PagedGameGrid({ hall = ALL_HALL, sub = '', q = '', initial = null, emptyText, loggedIn, tileVariant = 'default', onTotal }: PagedGameGridProps) {
  const [st, setSt] = useState<State>(() => (initial ? fromSlice(initial) : EMPTY));
  const [pcShown, setPcShown] = useState(PC_VISIBLE_STEP);
  // ── 电脑端(≥1024px)分支 ──────────────────────────────────────────────────────────
  // 只在游戏厅那一档(`hall`)出现:原型 `NFGG-PC-游戏厅.html` 的 5 列网格 / 进度条式「加载更多」/ 空态。
  // 共用取数状态；电脑端每次展开 20 款，手机继续滚动自动取下一页。
  // 手机那份 DOM 原样保留,只在电脑端加 `lg:hidden`。首页搜索(`default` 档)两端都不受影响。
  const pc = tileVariant === 'hall';
  const mobOnly = pc ? ' lg:hidden' : '';
  const loadingPc = st.loading && st.items.length === 0;
  const totalForPc = loadingPc ? null : st.total;
  useEffect(() => { if (onTotal && totalForPc !== null) onTotal(totalForPc); }, [onTotal, totalForPc]);

  // 换厅或改关键字 = 换了一个查询,状态必须整份重来 ——
  // 不重置的话,上一个厅剩下的游戏会留在新厅的列表顶部(而且计数还是旧的)。
  const key = JSON.stringify([hall, sub, q]); // 不用分隔符拼：厅 id 与关键字都是任意文本，拼接会撞
  const keyRef = useRef(key);
  const initialRef = useRef(initial);

  // **请求的时序闸**:玩家连着改关键字时,先发的请求可能后回来。
  // 不管的话,列表会闪成一个更早的关键字的结果,而搜索框里显示的是新的那个。
  const runRef = useRef(0);

  const fetchPage = useCallback(async (offset: number, append: boolean) => {
    const run = ++runRef.current;
    const forKey = keyRef.current;
    setSt((p) => ({ ...p, loading: true, error: null }));
    try {
      const url = `/api/games/browse?hall=${encodeURIComponent(hall)}&q=${encodeURIComponent(q)}`
        + `&sub=${encodeURIComponent(sub)}&offset=${offset}&limit=${BROWSE_PAGE_SIZE}`;
      const res = await fetch(url, { cache: 'no-store' });
      const body = await res.json().catch(() => null);
      if (run !== runRef.current || forKey !== keyRef.current) return false; // 已被更新的查询取代
      if (!res.ok || !body?.ok) throw new Error(body?.error || '加载失败');
      const slice = body.data as BrowseSlice<LobbyGame>;
      setSt((p) => append
        ? { ...fromSlice(slice), items: [...p.items, ...slice.items] }
        : fromSlice(slice));
      return true;
    } catch (e) {
      if (run !== runRef.current || forKey !== keyRef.current) return false;
      setSt((p) => ({ ...p, loading: false, error: e instanceof Error ? e.message : '加载失败' }));
      return false;
    }
  }, [hall, sub, q]);

  useEffect(() => {
    keyRef.current = key;
    setPcShown(PC_VISIBLE_STEP);
    // 服务端直出过首屏、且这是首次渲染 → 直接用,不要多打一次请求。
    if (initialRef.current) { initialRef.current = null; return; }
    void fetchPage(0, false);
  }, [key, fetchPage]);

  const loadMore = useCallback(() => {
    setSt((p) => {
      if (p.loading || p.nextOffset === null) return p;
      void fetchPage(p.nextOffset, true);
      return p;
    });
  }, [fetchPage]);

  // 电脑端原型每次展示 20 款；服务端首屏仍沿用共享的 60 款分页，避免影响手机。
  const loadMorePc = () => {
    if (st.loading) return;
    if (pcShown < st.items.length) {
      setPcShown((n) => Math.min(n + PC_VISIBLE_STEP, st.items.length));
      return;
    }
    if (st.nextOffset !== null) {
      void fetchPage(st.nextOffset, true).then((loaded) => {
        if (loaded) setPcShown((n) => n + PC_VISIBLE_STEP);
      });
    }
  };

  // 自动加载:哨兵进视口就取下一页。**这只是加速,不是唯一入口**(见约定①)。
  const sentinel = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((es) => {
      if (pc && window.matchMedia('(min-width: 1024px)').matches) return;
      if (es.some((e) => e.isIntersecting)) loadMore();
    }, { rootMargin: '600px' });
    io.observe(el);
    return () => io.disconnect();
  }, [loadMore, pc]);

  if (st.loading && st.items.length === 0) {
    const skel = (
      <div className={`grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-4 lg:grid-cols-5 lg:gap-2.5 xl:grid-cols-6${mobOnly}`}>
        {Array.from({ length: 12 }, (_, i) => <div key={i} className="au-skel aspect-[5/6] rounded-2xl" />)}
      </div>
    );
    if (!pc) return skel;
    return (
      <>
        {skel}
        <div className="pc-ggrid hidden lg:grid" aria-hidden>
          {Array.from({ length: 10 }, (_, i) => <div key={i} className="pc-hgcard pc-skel" />)}
        </div>
      </>
    );
  }

  if (st.items.length === 0) {
    const mobileEmpty = (
      <div className={`glass rounded-2xl px-5 py-10 text-center text-sm${mobOnly}`} style={{ color: 'var(--au-sub)' }}>
        <p>{st.error ? `${st.error}，请稍后重试` : emptyText}</p>
        {st.error ? (
          <button type="button" className="au-ghost mt-3" onClick={() => void fetchPage(0, false)}>重新加载</button>
        ) : tileVariant === 'hall' ? (
          <Link href="/games" className="au-ghost mt-3 inline-flex">去全部游戏</Link>
        ) : null}
      </div>
    );
    if (!pc) return mobileEmpty;
    return (
      <>
        {mobileEmpty}
        {/* 电脑端空态(原型 `.empty`):一句话 + 一个真能走的出口。原型「看看这些」的热门推荐没有数据来源,不画。 */}
        <div className="pc-empty hidden lg:flex">
          <div className="pc-eg" aria-hidden>🔍</div>
          <h3>{st.error ? '加载失败' : emptyText}</h3>
          <p>{st.error ? `${st.error},请稍后重试` : q ? '换个关键字试试,或者回到全部游戏看看。' : '这里暂时还没有游戏,去全部游戏看看。'}</p>
          <div className="pc-sug">
            {st.error
              ? <button type="button" className="pc-btn pc-btn-pri pc-btn-sm" onClick={() => void fetchPage(0, false)}>重试</button>
              : <Link href="/games" className="pc-btn pc-btn-ghost pc-btn-sm">去全部游戏</Link>}
          </div>
        </div>
      </>
    );
  }

  return (
    <div className={`space-y-3${pc ? ' pc-paged' : ''}`}>
      {/* 手机三列(NFGG 2026-09-21 设计稿「游戏厅」),≥sm 起与改版前一致。
          ⚠️ `loggedIn` **必须继续透传**:旧设计稿那一版的 `GameTile` 还没有这个参数(它早于
          「未登录点卡片弹登录框」那次改动),照搬会让未登录玩家点卡片直接跳走而不是弹登录框 —— 不报错,只是那道门没了。 */}
      <div className={`grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-4 lg:grid-cols-5 lg:gap-2.5 xl:grid-cols-6${mobOnly}`}>
        {/* **不传 `badge`**:卡片左上角的厂商标识 PO 2026-09-20 晚已定删除(接了第二家之后它会把别家标成 PP)。
            `hall` 档的厂商名写在封面**下面**那一行(见 `GameTile` 的 `au-tile-hall-meta`),那是另一个位置、另一件事。 */}
        {st.items.map((g) => <GameTile key={g.code} g={g} loggedIn={loggedIn} variant={tileVariant} />)}
      </div>
      {/* 电脑端 5 列网格(<1180 4 列),卡片 = 原型 `.gcard`。`loggedIn` 同样必须透传(未登录点卡片弹登录框)。 */}
      {pc && (
        <div className="pc-ggrid hidden lg:grid">
          {st.items.slice(0, pcShown).map((g) => <PcGameCard key={g.code} g={g} loggedIn={loggedIn} />)}
        </div>
      )}
      {/* 手机滚动自动加载；电脑端按原型由玩家点击底部按钮逐批展开。 */}
      <div ref={sentinel} aria-hidden className="h-px" />
      {st.error && (
        <p className={`text-center text-xs${mobOnly}`} style={{ color: 'var(--au-down)' }}>{st.error},可以再点一次</p>
      )}
      {st.nextOffset !== null && (
        <div className={`flex justify-center pt-1${mobOnly}`}>
          <button type="button" className={tileVariant === 'hall' ? 'nfgg-hall-more' : 'au-ghost'} onClick={loadMore} disabled={st.loading}>
            {st.loading ? '加载中…' : tileVariant === 'hall' ? '加载更多' : `加载更多(还有 ${st.total - st.items.length} 款)`}
          </button>
        </div>
      )}
      {tileVariant === 'hall' && st.nextOffset === null && <p className="nfgg-hall-end lg:hidden">没有更多了</p>}
      {/* 电脑端「加载更多」(原型 `.more`):已显示 n / total + 进度条 + 真按钮。到底了按钮收起。 */}
      {pc && (
        <div className="pc-hmore hidden lg:flex">
          <span className={st.error ? 'pc-err' : undefined}>
            {st.error ? `${st.error},可以再点一次` : `已显示 ${Math.min(pcShown, st.items.length).toLocaleString('en-US')} / ${st.total.toLocaleString('en-US')}`}
          </span>
          <div className="pc-bar"><i style={{ width: `${st.total ? Math.min(100, (Math.min(pcShown, st.items.length) / st.total) * 100) : 0}%` }} /></div>
          {Math.min(pcShown, st.items.length) < st.total && (
            <button type="button" className="pc-btn pc-btn-ghost pc-btn-sm" onClick={loadMorePc} disabled={st.loading}>
              {st.loading ? '加载中…' : st.error ? '重试' : '加载更多'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
