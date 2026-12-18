'use client';
import { useCallback, useEffect, useRef, useState } from 'react';

interface FeedRow {
  id: string;
  game: string;
  player: string;
  currency: string;
  bet: string;
  payout: string;
  multiplier: number;
  win: boolean;
}

// 实时投注区:玻璃表格(全部 / 大奖 Tab)。
// 数据 /api/feed 5s 轮询;「大奖」由服务端按租户配置阈值筛选(?big=1,阈值随响应返回);
// 新行滑入;连续失败 3 次显示错误条(可重试)。
export function LiveSection() {
  const [rows, setRows] = useState<FeedRow[] | null>(null); // null = 加载中
  const [tab, setTab] = useState<'all' | 'big'>('all');
  const [bigMult, setBigMult] = useState(50); // 服务端配置值,响应到达后更新
  const [failed, setFailed] = useState(false);
  const failCount = useRef(0);
  const seen = useRef<Set<string>>(new Set());
  const isFirst = useRef(true);

  const load = useCallback(async (mode: 'all' | 'big') => {
    try {
      const res = await fetch(mode === 'big' ? '/api/feed?big=1' : '/api/feed');
      const json = await res.json();
      if (!json.ok) throw new Error();
      failCount.current = 0;
      setFailed(false);
      if (typeof json.data.bigMultiplier === 'number') setBigMult(json.data.bigMultiplier);
      setRows(json.data.feed as FeedRow[]);
    } catch {
      failCount.current += 1;
      if (failCount.current >= 3) setFailed(true);
    }
  }, []);

  useEffect(() => {
    setRows(null); // 切 Tab 回到骨架态,避免旧列表闪现
    load(tab);
    const t = setInterval(() => load(tab), 5000);
    return () => clearInterval(t);
  }, [load, tab]);

  // 记录已见行:首屏不做进入动画,之后的新行滑入。
  useEffect(() => {
    if (!rows) return;
    if (isFirst.current) { isFirst.current = false; rows.forEach((r) => seen.current.add(r.id)); return; }
    const id = setTimeout(() => rows.forEach((r) => seen.current.add(r.id)), 400);
    return () => clearTimeout(id);
  }, [rows]);

  // 「大奖」已在服务端过滤,这里只截断展示条数。
  const shown = (rows ?? []).slice(0, 10);

  // 中奖跑马灯曾上移为全局组件 WinsTicker,2026-09-13 PO 定删除;此处只有表格。
  return (
    <div className="space-y-3">
      <div className="glass overflow-hidden rounded-2xl">
        <div className="flex items-center gap-2 px-4 pb-1 pt-3">
          <span className="h-2 w-2 animate-pulse rounded-full" style={{ background: 'var(--au-up)' }} />
          <h2 className="flex-1 text-sm font-extrabold">实时投注</h2>
          <button className="au-seg !py-1.5 text-xs" data-active={tab === 'all'} onClick={() => setTab('all')}>全部</button>
          <button className="au-seg !py-1.5 text-xs" data-active={tab === 'big'} onClick={() => setTab('big')}>大奖 ≥×{bigMult}</button>
        </div>

        {failed && (
          <div className="mx-4 my-2 flex items-center gap-3 rounded-xl px-3 py-2 text-xs" style={{ background: 'var(--au-navon)', color: 'var(--au-sub)' }}>
            实时数据暂不可用
            <button onClick={() => load(tab)} className="font-bold underline" style={{ color: 'var(--au-tag)' }}>重试</button>
          </div>
        )}

        <div className="grid grid-cols-[1.2fr_1fr_.7fr_.9fr] gap-2 px-4 py-2 text-xs font-semibold" style={{ color: 'var(--au-sub)' }}>
          <span>游戏</span><span>玩家</span><span className="text-right">倍数</span><span className="text-right">派彩</span>
        </div>

        {rows === null ? (
          <div className="space-y-2 px-4 pb-4">
            {[0, 1, 2, 3].map((i) => <div key={i} className="au-skel h-8" />)}
          </div>
        ) : shown.length === 0 ? (
          <p className="px-4 pb-6 pt-2 text-center text-sm" style={{ color: 'var(--au-sub)' }}>
            {tab === 'big' ? `还没有 ≥×${bigMult} 的大奖,去创造第一个` : '暂无投注,快来开第一局'}
          </p>
        ) : (
          <div>
            {shown.map((r) => (
              <div
                key={r.id}
                className={`grid grid-cols-[1.2fr_1fr_.7fr_.9fr] items-center gap-2 border-t px-4 py-2 text-xs font-semibold${seen.current.has(r.id) ? '' : ' animate-slide-up'}`}
                style={{ borderColor: 'var(--au-hair)' }}
              >
                <span className="truncate">{r.game}</span>
                <span className="truncate" style={{ color: 'var(--au-sub)' }}>{r.player}</span>
                <span className="text-right font-mono tabular-nums" style={{ color: r.win ? 'var(--au-up)' : 'var(--au-sub)' }}>×{r.multiplier}</span>
                <span className="text-right font-mono tabular-nums" style={{ color: r.win ? 'var(--au-up)' : 'var(--au-sub)' }}>
                  {r.win ? `+${r.payout}` : r.payout} {r.currency}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
