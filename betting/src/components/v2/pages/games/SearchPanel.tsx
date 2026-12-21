'use client';

import { useEffect, useRef, useState } from 'react';
import { V2_SEARCH_GROUPS, V2_SEARCH_LIMIT, V2_CATEGORY_NAMES, v2SearchPanelItems } from './hallMap';
import { v2Browse, type V2LobbyGame } from './browse';
import { v2NoCoverBackground } from './noCover';
import { maskedName } from './maskText';

// 「搜索游戏」弹层的正文(设计稿 `search()` / `searchResults()`:搜索框 + 分组胶囊 + 结果列表)。
// 由大厅页的 `search` 动作经 `openPanel` 放进外壳的 `#panel`;结果的点击写 `data-action="game/<code>"`,
// 交给大厅页同一个处理(已登录进游戏、未登录去登录),这里不另写一份。
//
// 取数走大厅接口(`src/lib/v2/api.ts` 的 `v2GamesBrowse`,经 `./browse` 的 `v2Browse`):
//   · 关键字 ≥ 2 字 → `q=`,**全站搜**(平台口径,2026-08-14 拍板;接口此时忽略厅),分组胶囊在取回的结果里按分类筛;
//   · 关键字 < 2 字 → 按厅浏览:「全部」= 全部游戏,其余 = 该分组对应的平台厅(对不上的分组没有结果)。
// 两种取法回来的结果都经 `v2SearchPanelItems` 只留 /v2 大厅看得到的厅(X11:「原创」「棋牌」「加密指数」等搜不出,
// 口径是 hallMap 的 `V2_HALL_MAP`,`hallIds` 是大厅页服务端按它查出的那一份)。

const SEARCH_MIN = 2;

export default function SearchPanel({ hallIds, remember }: {
  hallIds: Readonly<Record<string, string | null>>;
  remember: (items: V2LobbyGame[]) => void;
}) {
  const [term, setTerm] = useState('');
  const [group, setGroup] = useState<string>('全部');
  const [items, setItems] = useState<V2LobbyGame[] | null>(null);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const token = useRef(0);

  // 弹层打开时外壳把焦点放在关闭按钮上;设计稿把焦点给搜索框(`focus:'#query'`),在它之后补一次。
  useEffect(() => {
    const t = setTimeout(() => input.current?.focus({ preventScroll: true }), 0);
    return () => clearTimeout(t);
  }, []);

  const groupCat = V2_SEARCH_GROUPS.find(([g]) => g === group)?.[1] ?? null;
  const groupHall = groupCat ? (hallIds[groupCat] ?? null) : null;
  const q = term.trim();

  useEffect(() => {
    const mine = ++token.current;
    const searching = q.length >= SEARCH_MIN;
    if (!searching && groupCat && !groupHall) { setItems([]); setError(''); return; }
    const t = setTimeout(async () => {
      const r = await v2Browse(searching ? { q, limit: V2_SEARCH_LIMIT } : { hall: groupHall, limit: V2_SEARCH_LIMIT });
      if (mine !== token.current) return;
      if (!r.ok) { setError(r.message); setItems([]); return; }
      const shown = v2SearchPanelItems(r.data.items, { searching, grouped: !!groupCat, groupHall, hallIds });
      remember(shown);
      setError('');
      setItems(shown);
    }, searching ? 250 : 0);
    return () => clearTimeout(t);
  }, [q, groupCat, groupHall, hallIds, remember]);

  const catOfHall = new Map(Object.entries(hallIds).filter(([c, id]) => id && c !== 'fish-db').map(([c, id]) => [id as string, c]));
  const groupName = (g: V2LobbyGame) => {
    const c = g.categoryId ? catOfHall.get(g.categoryId) : undefined;
    return c ? V2_CATEGORY_NAMES[c] : (g.categoryLabel ?? '');
  };

  return (
    <>
      <label className="search-field">
        <input
          ref={input}
          type="search"
          id="query"
          aria-label="搜索游戏名称或分类"
          maxLength={50}
          placeholder="搜索游戏名称或分类"
          autoComplete="off"
          value={term}
          onChange={(e) => setTerm(e.target.value)}
        />
      </label>
      <div className="chips">
        {V2_SEARCH_GROUPS.map(([g]) => (
          <button type="button" key={g} aria-pressed={g === group} onClick={() => setGroup(g)}>{g}</button>
        ))}
      </div>
      <div className="search-results" id="results" aria-live="polite">
        {items === null ? null : items.length ? items.map((g) => (
          <button
            type="button"
            key={g.code}
            className="result"
            data-action={`game/${encodeURIComponent(g.code)}`}
            aria-disabled={g.maskLabel ? true : undefined}
          >
            {g.imageUrl ?? g.pcImageUrl
              ? <img src={(g.imageUrl ?? g.pcImageUrl) as string} alt="" draggable={false} decoding="async" />
              : <i aria-hidden="true" style={{ width: 45, height: 45, flex: 'none', borderRadius: 6, background: v2NoCoverBackground(g.code), display: 'flex', alignItems: 'center', justifyContent: 'center', fontStyle: 'normal', fontSize: 24, lineHeight: 1 }}>{g.emoji}</i>}
            <span><b>{g.name}</b><small>{maskedName(g, groupName(g))}</small></span>
          </button>
        )) : <p className="empty">{error || '没有找到相关游戏'}</p>}
      </div>
    </>
  );
}
