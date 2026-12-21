'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useV2Action, useV2Surfaces, V2Wide } from '@/components/v2/common/V2Surfaces';
import { useV2Carousel } from '@/components/v2/common/useV2Carousel';
import {
  V2_CATEGORY_NAMES, V2_LOBBY_TABS, V2_MOBILE_PAGE, V2_SEARCH_LIMIT, V2_WIDE_PAGE,
  v2CardShape, v2LobbyTab, v2PageWindow, v2PlayLoginHref, v2WideSearchPage,
} from './hallMap';
import { v2Browse, type V2BrowsePage, type V2LobbyGame } from './browse';
import SearchPanel from './SearchPanel';
import { v2NoCoverBackground } from './noCover';
import { maskedLabel, maskedName } from './maskText';
import { LOBBY_SURFACE } from './surface';
import { v2WantsSearch } from '@/components/v2/common/shellActions';

/**
 * /v2 游戏大厅(P3)。手机画面照设计稿 `view-slots` / `view-live` / `view-fish` / `view-fish-db` / `view-lottery` /
 * `view-sports` 模板(链游 = 设计稿的空态),宽屏照演示脚本 `pcLobby()` / `pcResults()`,放进 `<V2Wide>`。
 * 类名原样保留;点击只写 `data-action`,公共导航(分类栏 `games/*`、横幅)由外壳分派,页面私有的
 * `game/*` · `vendor/*` · `page/*` · `search` · `search-reset` · `reload` 在这里用 `useV2Action` 注册。
 *
 * 点游戏:**只用服务端给的这一款的 `href`**(首屏来自 `hallPage`,翻页 / 搜索来自大厅接口(api.ts `v2GamesBrowse`),
 * 都是服务端按 Host 租户算好的目录;页面只按 code 在已取回的目录里**找**,不拼地址)。
 * 已登录 → 进现有游戏页;未登录 → `/v2/login?next=/v2/games/<类>?play=<code>`,回来由页面服务端再查一次目录。
 */

export type V2LobbyChip = { id: string; label: string };

const asset = (file: string) => `/v2/assets/${file}`;


/** 大厅横幅(设计稿 `bannerCatalog`:四张分类横幅,第 2 张是模板自带的捕鱼图,其余三张叠英中两行字)。 */
const BANNERS: ReadonlyArray<{ key: string; label: string; en: string | null; src: string }> = [
  { key: 'sports', label: '体育赛事', en: 'SPORTS', src: 'c411c.webp' },
  { key: 'fish', label: '街机捕鱼', en: null, src: '9c0ea.webp' },
  { key: 'slots', label: '电子游艺', en: 'SLOTS', src: 'c411a.webp' },
  { key: 'live', label: '视讯大厅', en: 'LIVE', src: 'c411b.webp' },
];

/** 宽屏顶部三张小横幅(设计稿 `pcBanners` 取 [1,0,2] 的顺序)。 */
const PC_MINI: ReadonlyArray<readonly [string, string, string]> = [
  ['slots', 'slotbanner.webp', '经典老虎机'],
  ['fish', 'hero.webp', '街机捕鱼'],
  ['live', 'livebanner.webp', '真人入席'],
];

/** 没有封面图的游戏(平台目录里 imageUrl / pcImageUrl 都空):照旧大厅手机卡兜底 —— 按 code 的渐变 + 居中 emoji(`noCover.ts`)。 */
const noCover = (g: V2LobbyGame): CSSProperties => ({ background: v2NoCoverBackground(g.code), display: 'flex', alignItems: 'center', justifyContent: 'center' });
// 手机树整体 zoom 0.5(750 设计稿宽),72 渲染出来是 36px = 旧手机卡 `text-4xl`;宽屏不缩放,48。
const NoCoverGlyph = ({ g, wide }: { g: V2LobbyGame; wide?: boolean }) =>
  g.emoji ? <b aria-hidden="true" style={{ fontSize: wide ? 48 : 72, lineHeight: 1, fontWeight: 400 }}>{g.emoji}</b> : null;

const coverOf = (g: V2LobbyGame, wide: boolean) => (wide ? g.pcImageUrl ?? g.imageUrl : g.imageUrl ?? g.pcImageUrl);
const gameAction = (g: V2LobbyGame) => (g.maskLabel ? undefined : `game/${encodeURIComponent(g.code)}`);

function Banner() {
  const { index, paused, select, togglePause, rootProps, swipeProps } = useV2Carousel(BANNERS.length);
  const cur = BANNERS[index] ?? BANNERS[0];
  const playLabel = paused ? '播放横幅自动切换' : '暂停横幅自动切换';
  return (
    <div className="f24 promo-banner" role="region" aria-roledescription="轮播图" aria-label="精选游戏" data-slide={index} {...rootProps}>
      {BANNERS.map((b, i) => (b.en === null ? (
        <div key={b.key} className={`f25 banner-slide${i === index ? ' is-active' : ''}`} aria-hidden="true">
          <img alt="FISHING 街机捕鱼" className="f26" src={asset(b.src)} draggable={false} decoding="async" />
        </div>
      ) : (
        <div key={b.key} className={`banner-slide banner-new${i === index ? ' is-active' : ''}`} aria-hidden="true">
          <img alt="" src={asset(b.src)} draggable={false} decoding="async" />
          <span className="banner-copy"><b lang="en">{b.en}</b><strong>{b.label}</strong></span>
        </div>
      )))}
      <button type="button" className="banner-hit" data-action={`games/${cur.key}`} aria-label={`打开${cur.label}`} {...swipeProps} />
      <div className="banner-dots" role="group" aria-label="切换横幅">
        {BANNERS.map((b, i) => (
          <button type="button" key={b.key} className="banner-dot" aria-label={`第 ${i + 1} 张，${b.label}`} aria-current={String(i === index) as 'true' | 'false'} onClick={() => select(i)} />
        ))}
      </div>
      <button type="button" className="banner-play" aria-label={playLabel} title={playLabel} aria-pressed={paused} onClick={togglePause} />
    </div>
  );
}

/** 分类栏(设计稿 `lobbyTabs`):手机 `.category-rail` 与宽屏 `.pc-filter nav` 同一份按钮。 */
function Tabs({ active }: { active: string }) {
  return (
    <>
      {V2_LOBBY_TABS.map((id) => (
        <button type="button" key={id} data-action={`games/${id}`} aria-label={V2_CATEGORY_NAMES[id]} aria-current={id === active ? 'page' : undefined}>
          <img draggable={false} className="pc-icon" src={asset(`${id}.svg`)} alt="" />
          <span>{V2_CATEGORY_NAMES[id]}</span>
        </button>
      ))}
    </>
  );
}

type EmptySpec = { title: string; text: string; button: string; action: string };

/** 手机空态 / 错误态(设计稿 `emptyList`:`.catalog-empty` + 标题 + 一句 + 一个按钮)。 */
function Empty({ title, text, button, action }: EmptySpec) {
  return (
    <div className="catalog-empty">
      <strong>{title}</strong>{text}<br />
      <button type="button" data-action={action}>{button}</button>
    </div>
  );
}

/**
 * 宽屏空态 / 错误态(设计稿 `pcResults()`:`.pc-empty` = 一句 + 一个按钮,没有标题;T02c 起换上,D-677 ③)。
 * `.pc-empty` 与旧站 `hall.css` 撞名,护栏在外壳 `shell.css`。
 */
function PcEmpty({ text, button, action }: EmptySpec) {
  return (
    <div className="pc-empty">
      {text}<button type="button" data-action={action}>{button}</button>
    </div>
  );
}

type Filter = { sub: string | null; q: string };

export default function GamesLobby({ cat, hall, hallIds, first, chips, failed }: {
  cat: string;
  /** 本分类对上的平台厅 id;null = 空厅(设计稿空态)。 */
  hall: string | null;
  /** 七个设计稿分类各自的平台厅 id(搜索面板按分组筛用)。 */
  hallIds: Readonly<Record<string, string | null>>;
  first: V2BrowsePage;
  chips: V2LobbyChip[];
  failed: boolean;
}) {
  const router = useRouter();
  const { member, notice, openPanel, closePanel } = useV2Surfaces();
  const tab = v2LobbyTab(cat);
  const name = V2_CATEGORY_NAMES[cat] ?? '';
  const shape = v2CardShape(cat);

  const [filter, setFilter] = useState<Filter>({ sub: null, q: '' });
  const [typed, setTyped] = useState('');
  const [list, setList] = useState<V2BrowsePage>(first);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(0);
  const [pageCache, setPageCache] = useState<Record<string, V2LobbyGame[]>>({});
  const [cols, setCols] = useState(3);
  const token = useRef(0);
  const known = useRef(new Map<string, V2LobbyGame>());
  const sentinel = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLDivElement>(null);

  const remember = useCallback((items: V2LobbyGame[]) => {
    for (const g of items) known.current.set(g.code, g);
  }, []);
  remember(first.items);

  const filterKey = `${filter.sub ?? ''}|${filter.q}`;

  // 筛选变了(厂商 / 宽屏搜索框):从第 0 条重取。首屏(无筛选)用服务端给的那一页,不重复请求。
  // 带关键字 = 全站搜(接口忽略厅):一次取搜索上限那么多,经 `v2WideSearchPage` 只留 /v2 大厅看得到的厅
  // (X11:「原创」「棋牌」「加密指数」等搜不出;口径同搜索弹层,hallMap 的 `V2_HALL_MAP`),总数按滤后算、不再续取。
  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) { firstRun.current = false; return; }
    const mine = ++token.current;
    setPage(0);
    setPageCache({});
    if (!hall && !filter.q) { setList({ items: [], total: 0, nextOffset: null }); return; }
    if (!filter.sub && !filter.q) { setList(first); return; }
    setLoading(true);
    void v2Browse({ hall, sub: filter.sub, q: filter.q || null, limit: filter.q ? V2_SEARCH_LIMIT : V2_MOBILE_PAGE }).then((r) => {
      if (mine !== token.current) return;
      setLoading(false);
      if (!r.ok) { notice(r.message); return; }
      const next = filter.q ? v2WideSearchPage(r.data, hallIds) : r.data;
      remember(next.items);
      setList(next);
    });
  }, [filter.sub, filter.q, hall, hallIds, first, notice, remember]);

  // 宽屏搜索框:输入停 250ms 再取;不足 2 个字按厅浏览(与接口口径一致)。
  useEffect(() => {
    const q = typed.trim();
    const eff = q.length >= 2 ? q : '';
    if (eff === filter.q) return;
    const t = setTimeout(() => setFilter((f) => ({ ...f, q: eff })), 250);
    return () => clearTimeout(t);
  }, [typed, filter.q]);

  // 手机:滚到列表底部续取下一页(设计稿是静态整页,没有「加载更多」按钮,这里不加可见元素)。
  const loadMore = useCallback(() => {
    if (loading || list.nextOffset === null) return;
    const mine = token.current;
    setLoading(true);
    void v2Browse({ hall, sub: filter.sub, q: filter.q || null, offset: list.nextOffset, limit: V2_MOBILE_PAGE }).then((r) => {
      if (mine !== token.current) return;
      setLoading(false);
      if (!r.ok) { notice(r.message); return; }
      remember(r.data.items);
      setList((cur) => ({ items: [...cur.items, ...r.data.items], total: r.data.total, nextOffset: r.data.nextOffset }));
    });
  }, [loading, list.nextOffset, hall, filter.sub, filter.q, notice, remember]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el || list.nextOffset === null) return;
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) loadMore(); });
    io.observe(el);
    return () => io.disconnect();
  }, [loadMore, list.nextOffset]);

  // 三列方卡:按渲染出来的标题宽度决定列数(设计稿 `fitCardTitles`:标题放得下就三列,字大了卡变宽)。
  useEffect(() => {
    const box = grid.current;
    if (!box || shape !== 'tile') return;
    const fit = () => {
      const width = box.getBoundingClientRect().width;
      const inks = Array.from(box.querySelectorAll<HTMLElement>('.game-caption .title-ink'));
      if (!width || !inks.length) return;
      const widest = Math.max(...inks.map((e) => e.getBoundingClientRect().width));
      if (!widest) return;
      const unit = width / 694;
      const gap = 12 * unit;
      const padding = 12 * unit;
      setCols(Math.max(1, Math.min(3, Math.floor((width + gap + 0.2) / (widest + gap + padding)))));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(box);
    return () => ro.disconnect();
  }, [shape, list.items]);

  // 分类栏把当前项滚进可见区(设计稿 `revealChoice`)。
  useEffect(() => {
    const r = rail.current;
    const b = r?.querySelector<HTMLElement>('[aria-current=page]');
    if (!r || !b) return;
    const edge = parseFloat(getComputedStyle(r).paddingLeft) || 0;
    const left = b.offsetLeft - edge;
    const right = b.offsetLeft + b.offsetWidth + edge;
    if (left < r.scrollLeft) r.scrollLeft = left;
    else if (right > r.scrollLeft + r.clientWidth) r.scrollLeft = right - r.clientWidth;
  }, [tab]);

  // ── 宽屏分页 ──
  const pageCount = Math.ceil(list.total / V2_WIDE_PAGE);
  const pageStart = page * V2_WIDE_PAGE;
  const covered = list.items.length >= Math.min(list.total, pageStart + V2_WIDE_PAGE);
  const pageItems = covered ? list.items.slice(pageStart, pageStart + V2_WIDE_PAGE) : (pageCache[`${filterKey}#${page}`] ?? null);

  const goPage = useCallback((n: number) => {
    if (n < 0 || n >= pageCount) return;
    setPage(n);
    const start = n * V2_WIDE_PAGE;
    if (list.items.length >= Math.min(list.total, start + V2_WIDE_PAGE) || pageCache[`${filterKey}#${n}`]) return;
    const mine = token.current;
    void v2Browse({ hall, sub: filter.sub, q: filter.q || null, offset: start, limit: V2_WIDE_PAGE }).then((r) => {
      if (mine !== token.current) return;
      if (!r.ok) { notice(r.message); return; }
      remember(r.data.items);
      setPageCache((c) => ({ ...c, [`${filterKey}#${n}`]: r.data.items }));
    });
  }, [pageCount, list.items.length, list.total, pageCache, filterKey, hall, filter.sub, filter.q, notice, remember]);

  // ── 页面私有动作 ──
  useV2Action('game/', (action) => {
    let code = '';
    try { code = decodeURIComponent(action.slice('game/'.length)); } catch { return; }
    const g = known.current.get(code);
    if (!g || g.maskLabel) return;
    if (!/^\/(?![/\\])/.test(g.href)) return; // 只认站内路径(`/x`),不认 `//host` 与 `/\host`
    closePanel();
    if (member) window.location.assign(g.href);
    else router.push(v2PlayLoginHref(cat, g.code));
  });
  useV2Action('vendor/', (action) => {
    const chip = chips[Number(action.slice('vendor/'.length))];
    if (!chip) return;
    setTyped('');
    setFilter((f) => ({ q: '', sub: f.sub === chip.id ? null : chip.id }));
  });
  useV2Action('page/', (action) => goPage(Number(action.slice('page/'.length))));
  const openSearch = useCallback(
    () => openPanel({ title: '搜索游戏', body: <SearchPanel hallIds={hallIds} remember={remember} /> }),
    [openPanel, hallIds, remember],
  );
  useV2Action('search', openSearch);
  // 别的页点「搜索游戏」由外壳送到这里并带 `?search=1`(T09b #15,`common/shellActions.ts`):挂载后自动打开面板,
  // 再把参数从地址栏摘掉(刷新 / 后退回来不再自己弹)。首渲染不读浏览器值,放在 effect 里。
  const searchChecked = useRef(false);
  useEffect(() => {
    if (searchChecked.current) return; // 只在挂载时看一次地址
    searchChecked.current = true;
    if (!v2WantsSearch(window.location.search)) return;
    router.replace(window.location.pathname, { scroll: false });
    openSearch();
  }, [router, openSearch]);
  useV2Action('search-reset', () => { setTyped(''); setFilter((f) => ({ ...f, q: '' })); });
  useV2Action('reload', () => router.refresh());

  // ── 空态 / 错误态 ──
  // 手机与宽屏同一份判定与文案,只是画法不同(手机 `.catalog-empty`、宽屏 `.pc-empty`)。
  const emptySpec = (): EmptySpec => {
    if (failed) return { title: '加载失败', text: '游戏列表暂时打不开,请稍后再试。', button: '重新加载', action: 'reload' };
    if (filter.q) return { title: '暂无展示内容', text: '没有找到相关游戏。', button: '清空搜索', action: 'search-reset' };
    if (cat === 'slots') return { title: '暂无展示内容', text: `当前${name}分类暂未收录游戏。`, button: '返回首页', action: 'home' };
    return { title: '暂无展示内容', text: `当前${name}分类暂未收录游戏。`, button: '浏览电子', action: 'games/slots' };
  };
  const emptyFor = (): ReactNode => <Empty {...emptySpec()} />;
  const pcEmptyFor = (): ReactNode => <PcEmpty {...emptySpec()} />;
  const items = list.items;
  const empty = failed || items.length === 0;

  // ── 手机卡片 ──
  const tileCard = (g: V2LobbyGame) => {
    const lottery = cat === 'lottery';
    const src = coverOf(g, false);
    return (
      <div key={g.code} className={lottery ? 'f280 game-card' : 'f252 game-card'} data-action={gameAction(g)} role="button" tabIndex={0}
        aria-label={maskedLabel(g)} aria-disabled={g.maskLabel ? true : undefined} data-title={g.name}>
        <div className={lottery ? 'f281' : 'f254'} style={src ? undefined : noCover(g)}>
          {src ? <img alt={`${g.name}游戏封面`} className="f255" src={src} draggable={false} decoding="async" /> : <NoCoverGlyph g={g} />}
        </div>
        <div className="f256 game-caption"><p className="f257"><span className="title-ink">{maskedName(g, g.name)}</span></p></div>
      </div>
    );
  };
  const bannerCard = (g: V2LobbyGame) => {
    const src = coverOf(g, false);
    return (
      <div key={g.code} className="f258 game-card game-banner" data-action={gameAction(g)} role="button" tabIndex={0}
        aria-label={maskedLabel(g)} aria-disabled={g.maskLabel ? true : undefined} data-title={g.name}>
        <div className="f259" style={src ? undefined : noCover(g)}>{src ? <img alt={`${g.name}游戏封面`} className="f26" src={src} draggable={false} decoding="async" /> : <NoCoverGlyph g={g} />}</div>
        {cat === 'fish' || cat === 'fish-db' ? <div className="f276" /> : null}
        <div className="f260"><p className="f264">{maskedName(g, g.name)}</p></div>
      </div>
    );
  };

  const sub = filter.sub;

  return (
    <>
      <div className="f222 board game-board" style={{ ['--lobby-surface' as string]: LOBBY_SURFACE } as CSSProperties} data-screen={cat}>
        <div className="f130 game-content">
          <div className="f223">
            {/* 顶部假手机状态栏(「9:41 / 信号 / 电池」,演示件):图不画,框留着(T09b #13,同首页 / 优惠页 / 个人中心;P2 #7 · P4 #9) */}
            <div className="f3"><div className="f4" /></div>
            <div className="f8">
              <div className="f9">
                <div className="f224"><div className="f225"><img alt="" className="f6" src={asset('a92fb.svg')} draggable={false} decoding="async" /></div></div>
                <p className="f226" style={{ lineHeight: '45.0px' }}>游戏大厅</p>
                <div className="f227">
                  <div className="f132">
                    <div className="f133"><div className="f134"><div className="f135"><img alt="" className="f6" src={asset('58db0.svg')} draggable={false} decoding="async" /></div></div></div>
                    <div className="f136"><div className="f137"><img alt="" className="f6" src={asset('95dc1.svg')} draggable={false} decoding="async" /></div></div>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div className="f23"><Banner /></div>
          <div className="lobby-body">
            <div className="lobby-filters">
              <div className="f201">
                <div className="f228 rail-shell">
                  <div ref={rail} className="f229 horizontal category-rail" role="navigation" aria-label="游戏分类"><Tabs active={tab} /></div>
                </div>
              </div>
              {chips.length ? (
                <div className="f241 horizontal providers" role="group" aria-label="游戏厂商">
                  {chips.map((c, i) => (
                    <div key={c.id} className={`${c.id === sub ? 'f242' : 'f246'} vendor`} data-action={`vendor/${i}`} role="button" tabIndex={0}
                      aria-label={c.label} aria-pressed={c.id === sub} style={{ width: 'auto', minWidth: 160, paddingInline: 24 }}>
                      <p className={c.id === sub ? 'f63' : 'f128'} style={{ whiteSpace: 'nowrap' }}>{c.label}</p>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
            {empty ? (
              <div className="lobby-results" role="region" aria-label="游戏列表">{emptyFor()}</div>
            ) : shape === 'tile' ? (
              <div ref={grid} className="lobby-results tile-grid reflow" role="region" aria-label="游戏列表" style={{ ['--tile-cols' as string]: cols } as CSSProperties}>
                {items.map(tileCard)}
              </div>
            ) : (
              <div className="lobby-results" role="region" aria-label="游戏列表">{items.map(bannerCard)}</div>
            )}
            <div ref={sentinel} aria-hidden="true" />
          </div>
        </div>
      </div>

      <V2Wide>
        <div className="pc-mini">
          {PC_MINI.map(([k, file, alt]) => (
            <button type="button" key={k} data-action={`games/${k}`}><img draggable={false} src={asset(file)} alt={alt} /></button>
          ))}
        </div>
        <div className="pc-stuck">
          <div className="pc-filter">
            <nav aria-label="游戏分类"><Tabs active={tab} /></nav>
            <label className="pc-find">
              <img draggable={false} className="pc-icon" src={asset('find.svg')} alt="" />
              <input type="search" placeholder="搜索游戏" aria-label="搜索游戏" maxLength={48} value={typed}
                onChange={(e) => setTyped(e.target.value)} style={{ fontSize: 16 }} />
            </label>
          </div>
          {chips.length ? (
            <>
              <h2>游戏厂商</h2>
              <div className="pc-vendors">
                {chips.map((c, i) => (
                  <button type="button" key={c.id} data-action={`vendor/${i}`} aria-pressed={c.id === sub}>{c.label}</button>
                ))}
              </div>
            </>
          ) : null}
        </div>
        <div className="pc-list">
          <h2>游戏列表</h2>
          <div className="pc-results" aria-live="polite">
            {empty ? pcEmptyFor() : (
              <>
                <div className={`pc-grid${shape === 'banner' ? ' pc-wide' : ''}`}>
                  {(pageItems ?? []).map((g) => {
                    const src = coverOf(g, true);
                    return (
                      <button type="button" key={g.code} className="pc-game" data-action={gameAction(g)} aria-label={maskedLabel(g)}
                        aria-disabled={g.maskLabel ? true : undefined} title={g.maskLabel ? maskedLabel(g) : undefined}>
                        {src
                          ? <img draggable={false} src={src} alt={shape === 'banner' ? g.name : ''} />
                          : <i aria-hidden="true" style={{ ...noCover(g), aspectRatio: shape === 'banner' ? '694 / 254' : '1', fontStyle: 'normal' }}><NoCoverGlyph g={g} wide /></i>}
                        {shape === 'banner' && src ? null : <span>{maskedName(g, g.name)}</span>}
                      </button>
                    );
                  })}
                </div>
                {pageCount > 1 ? (
                  <nav aria-label="游戏分页" className="pc-pages">
                    <button type="button" data-action={`page/${page - 1}`} disabled={page === 0} aria-label="上一页">‹</button>
                    {v2PageWindow(page, pageCount).map((i) => (
                      <button type="button" key={i} data-action={`page/${i}`} aria-current={i === page ? 'page' : undefined}>{i + 1}</button>
                    ))}
                    <button type="button" data-action={`page/${page + 1}`} disabled={page + 1 === pageCount} aria-label="下一页">›</button>
                  </nav>
                ) : null}
              </>
            )}
          </div>
        </div>
      </V2Wide>
    </>
  );
}
