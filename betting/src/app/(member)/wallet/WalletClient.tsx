'use client';
import { useEffect, useState, useCallback, useMemo, useRef, Fragment } from 'react';
import { CopyButton } from '@/components/ui/CopyButton';
import { useSiteTime } from '@/components/aurora/SiteTime';
import { siteDate } from '@/lib/siteTime';
import { formatUsd } from '@/lib/money';
import Link from 'next/link';
import {
  ArrowDownOutlined, ArrowUpOutlined, CustomerServiceOutlined, DollarOutlined,
  LockOutlined, NfggWarningOutlined, ReloadOutlined, ThunderboltOutlined, TrophyOutlined,
} from '@/components/ui/icons';
import { openSupport } from '@/lib/openSupport';
import { openComingSoon } from '@/components/aurora/MobileFeedback';
import { refCellOf, type RefKind } from '@/lib/walletRefCell';
export { refCellOf };

interface HistoryItem {
  id: string; kind: string; type: 'DEPOSIT' | 'WITHDRAWAL' | 'BET' | 'PAYOUT' | 'ADJUSTMENT'; game: string; direction: 'in' | 'out';
  amount: string; currency: string; balanceAfter: string;
  withdrawalStatus: string | null; createdAt: string;
  reason?: string | null; mode?: string | null;
  /** 提现被拒时运营写的原因。与 reason 不是一回事:那个是分录类型标识。 */
  rejectNote?: string | null;
  reverseNote?: string | null;
  /** 编号:哪一种 + 值(注单号是 16 位纯数字,展示加分隔符)。分录的原始 reference 接口不再下发。 */
  refKind?: RefKind; refValue?: string | null;
  source?: string | null;
  withdrawalId?: string | null; network?: string | null; networkLabel?: string | null;
  payoutStatus?: string | null; toAddress?: string | null; addressUrl?: string | null;
  txHash?: string | null; txUrl?: string | null;
}
// 实时返水按日聚合行(防刷屏):把连续的同日「实时返水」逐笔并成一条。
interface AggRow { agg: true; id: string; count: number; amount: string; balanceAfter: string; createdAt: string }
const shortHex = (s?: string | null) => (s ? (s.length > 16 ? `${s.slice(0, 8)}…${s.slice(-6)}` : s) : '—');

// 显示层美元字符串 → 分整数(不引浮点):符号 + 整数部分×100 + 两位小数。
function usdToCents(s: string): number {
  const neg = s.trim().startsWith('-');
  const [i, f = ''] = s.replace('-', '').split('.');
  return (neg ? -1 : 1) * (Number(i || 0) * 100 + Number((f + '00').slice(0, 2)));
}
const centsToUsd = (c: number) => (c < 0 ? '-' : '') + Math.floor(Math.abs(c) / 100) + '.' + String(Math.abs(c) % 100).padStart(2, '0');
// 站点时区(ADR-42 批四):按**玩家浏览器**分日的话,同一笔流水在不同设备上会落到不同的一天。
const dayKey = (iso: string, tzOffsetMin: number) => siteDate(iso, tzOffsetMin);

// Collapse runs of consecutive same-day realtime-rebate items (they're contiguous in
// the VIP/奖励其它 views) into one AggRow. Single-item runs pass through unchanged.
// ⚠️ **不是 hook,也不许在里面调 hook**(2026-08-31 盘点)。它此前在函数体里调了
// `useSiteTime()`,而调用点是 `useMemo(...)` —— 依赖没变时回调根本不执行,
// 于是这个"hook"时调时不调。今天不炸纯属侥幸(`useContext` 不占 hook 槽),
// 但时区变了它不会重算,而且它把一个 hooks 规则违例摆在了显眼处等人照抄。
// 时区由调用方传进来:纯函数,能测,也不再有隐藏依赖。
function aggregateRealtimeRebate(items: HistoryItem[], tzOffsetMin: number): (HistoryItem | AggRow)[] {
  const out: (HistoryItem | AggRow)[] = [];
  let run: HistoryItem[] = [];
  const flush = () => {
    if (run.length >= 2) {
      const cents = run.reduce((s, r) => s + usdToCents(r.amount), 0);
      out.push({ agg: true, id: 'agg-' + run[0].id, count: run.length, amount: centsToUsd(cents), balanceAfter: run[0].balanceAfter, createdAt: run[0].createdAt });
    } else out.push(...run);
    run = [];
  };
  for (const h of items) {
    const isRt = h.reason === 'rebate' && h.mode === 'realtime';
    if (isRt && (run.length === 0 || dayKey(run[0].createdAt, tzOffsetMin) === dayKey(h.createdAt, tzOffsetMin))) { run.push(h); continue; }
    flush();
    if (isRt) run.push(h); else out.push(h);
  }
  flush();
  return out;
}

// 提现状态胶囊(Aurora 令牌):审核中/打款中=强调,已完成=赢色,已退回=灰。
function withdrawalStatusPill(s: string | null): { label: string; color: string } | null {
  switch (s) {
    case 'PENDING': return { label: '审核中', color: 'var(--au-tag)' };
    case 'PROCESSING': return { label: '打款中', color: 'var(--au-tag)' };
    case 'COMPLETED': return { label: '已完成', color: 'var(--au-up)' };
    case 'CANCELLED': return { label: '已退回', color: 'var(--au-sub)' };
    default: return null;
  }
}
interface DepositOrder {
  id: string; method: 'CRYPTO' | 'FIAT'; status: string; reconStatus: string;
  requestedCurrency: string; requestedAmount: string; usdCredited: string | null;
  address: string | null; txHash: string | null; createdAt: string;
}

// 轮询刷新时,把「最新一页」并回**已经滚出来的那串**记录:
// 同 id 的用新的覆盖(打款中 → 已到账),没见过的插到最前面。
// 直接整段替换的话,玩家滑到第 5 屏时会被弹回第 1 屏 —— 这正是无限滚动最容易做错的地方。
export function mergeById(prev: HistoryItem[], incoming: HistoryItem[]): HistoryItem[] {
  const fresh = new Map(incoming.map((i) => [i.id, i]));
  const seen = new Set(prev.map((p) => p.id));
  return [
    ...incoming.filter((i) => !seen.has(i.id)),
    ...prev.map((p) => fresh.get(p.id) ?? p),
  ];
}

/** 往下滑加载:把下一页接到尾巴上,顺手去重(轮询与滚动可能取到同一批)。 */
export function appendById(prev: HistoryItem[], next: HistoryItem[]): HistoryItem[] {
  const seen = new Set(prev.map((p) => p.id));
  return [...prev, ...next.filter((n) => !seen.has(n.id))];
}

const PAGE_SIZE = 10;
// 电脑端状态筛选(原型 NFGG-PC-交易记录 `#txSt`)。**只画不筛**:PRD 2026-09-23 修订「逻辑一律不改」
// 撤掉了接口加状态参数那一条,所以除「全部状态」外点了一律走「正在接入」,列表不动。
const PC_STATUS_CHIPS = ['审核中', '打款中', '已完成', '已退回'] as const;
const FILTERS = [{ v: '', l: '全部' }, { v: 'deposit', l: '充值' }, { v: 'withdraw', l: '提现' }, { v: 'game', l: '游戏' }, { v: 'vip', l: 'VIP/返水' }, { v: 'other', l: '奖励/其它' }];
type HistoryError = { status: number | 'network'; retryAt: number | null; attempts: number };
const HISTORY_BACKOFF_MS = [1000, 2000, 4000] as const;

async function wait(ms: number): Promise<void> {
  await new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function fetchHistoryPage(url: string): Promise<
  { data: { items: HistoryItem[]; total: number }; error?: never }
  | { data?: never; error: HistoryError }
> {
  let attempts = 0;
  while (true) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      const json = await res.json().catch(() => null) as { ok?: boolean; data?: { items: HistoryItem[]; total: number } } | null;
      if (res.ok && json?.ok && json.data) return { data: json.data };
      const status = res.ok ? 500 : res.status;
      if (status >= 500 && attempts < HISTORY_BACKOFF_MS.length) {
        await wait(HISTORY_BACKOFF_MS[attempts]); attempts++; continue;
      }
      const waitSeconds = status === 429 ? Math.max(5, Math.min(60, Number(res.headers.get('retry-after')) || 10)) : 0;
      return { error: { status, retryAt: waitSeconds ? Date.now() + waitSeconds * 1000 : null, attempts } };
    } catch {
      if (attempts < HISTORY_BACKOFF_MS.length) {
        await wait(HISTORY_BACKOFF_MS[attempts]); attempts++; continue;
      }
      return { error: { status: 'network', retryAt: null, attempts } };
    }
  }
}

export function WalletClient() {
  const t = useSiteTime();

  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [hTotal, setHTotal] = useState(0);
  const [hPage, setHPage] = useState(0);
  const [hLoading, setHLoading] = useState(false);
  const [hError, setHError] = useState<HistoryError | null>(null);
  const [hRetry, setHRetry] = useState<{ page: number; type: string; mode: 'replace' | 'append' | 'merge' } | null>(null);
  const [histType, setHistType] = useState('');
  const [deposits, setDeposits] = useState<DepositOrder[]>([]);
  // 电脑端表格「点行展开详情」(原型 `tr.exp` + `.txd`)。只是界面状态,不参与取数。
  const [openRows, setOpenRows] = useState<ReadonlySet<string>>(() => new Set());
  const toggleRow = useCallback((id: string) => {
    setOpenRows((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  // 移动端一直往下滑着加载,桌面端翻页(2026-07-26 用户定)。
  // 判断用 matchMedia 而不是猜:断点必须与 NFGG 手机壳的 `lg:` 一致(1024px)。
  const [mobile, setMobile] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1023.98px)');
    const sync = () => setMobile(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const loadHistory = useCallback(async (page: number, type = '', mode: 'replace' | 'append' | 'merge' = 'replace') => {
    setHLoading(true);
    setHError(null);
    setHRetry(null);
    try {
      const qs = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(page * PAGE_SIZE) });
      if (type) qs.set('type', type);
      const result = await fetchHistoryPage(`/api/wallet/history?${qs.toString()}`);
      if (result.error) {
        setHError(result.error);
        setHRetry({ page, type, mode });
        return;
      }
      const items = result.data.items;
      setHistory((prev) => (
        mode === 'append' ? appendById(prev, items)
          : mode === 'merge' ? mergeById(prev, items)
          : items
      ));
      setHTotal(result.data.total);
      setHPage(page);
    } finally { setHLoading(false); }
  }, []);
  const loadDeposits = useCallback(async () => {
    try {
      const res = await fetch('/api/wallet/deposits?limit=10');
      const json = await res.json();
      if (json.ok) setDeposits(json.data.orders);
    } catch { /* 充值轮询失败不影响交易记录本体 */ }
  }, []);

  // 切筛选、或在断点两侧来回拉窗口,都回到第一页重来 ——
  // 否则「已累积 3 页」和「当前第 3 页」两种口径会串在一起,列表与页码对不上。
  const reloadAll = useCallback(() => { loadDeposits(); loadHistory(0, histType); }, [loadDeposits, loadHistory, histType]);

  useEffect(() => { reloadAll(); }, [reloadAll, mobile]);

  // Refresh records/balance when a deposit/withdraw happens (from the global modals).
  useEffect(() => {
    const onChanged = () => { loadDeposits(); loadHistory(0, histType); };
    window.addEventListener('wallet:changed', onChanged);
    return () => window.removeEventListener('wallet:changed', onChanged);
  }, [loadDeposits, loadHistory, histType]);

  // 2026-07-26 起充值订单**不再渲染**(余额区已删),这份数据只剩一个用途:
  // 判断「有没有充值在途」来决定要不要轮询 —— 到账那一刻,记录里要自己多出一行。
  // 看着像死代码,其实是轮询的触发条件,别顺手删。
  const pendingCount = useMemo(() => deposits.filter((d) => d.status === 'CREATED' || d.status === 'CONFIRMING').length, [deposits]);
  // In-flight withdrawals (awaiting review / on-chain payout) → keep polling to reflect status.
  const inFlightWithdrawal = useMemo(() => history.some((h) => h.withdrawalStatus === 'PENDING' || h.withdrawalStatus === 'PROCESSING'), [history]);

  // Poll while any deposit/withdrawal is in flight, so 打款中→已到账 updates itself.
  useEffect(() => {
    if (pendingCount === 0 && !inFlightWithdrawal) return;
    const id = setInterval(() => {
      loadDeposits();
      // 移动端刷最新一页并并回列表(见 mergeById);桌面端刷当前这一页。
      if (mobile) loadHistory(0, histType, 'merge'); else loadHistory(hPage, histType);
    }, 8000);
    return () => clearInterval(id);
  }, [pendingCount, inFlightWithdrawal, loadDeposits, loadHistory, hPage, histType, mobile]);

  // 筛选行:移动端单行横滑。两件事必须用 JS 补,CSS 表达不了 ——
  //  ① 右缘渐隐只在真的还能往右滑时挂上(见 .au-chiprow 的注释);
  //  ② 进页面时把当前选中的筛选滚进视野 —— 玩家上次选的是最后一个「奖励/其它」,
  //     不滚的话他看到的是「全部」高亮不了、而列表已经被筛过,像出了 bug。
  const chipRow = useRef<HTMLDivElement>(null);
  const [chipMore, setChipMore] = useState(false);
  useEffect(() => {
    const el = chipRow.current;
    if (!el) return;
    const sync = () => setChipMore(el.scrollWidth - el.clientWidth - el.scrollLeft > 8);
    sync();
    el.addEventListener('scroll', sync, { passive: true });
    window.addEventListener('resize', sync);
    return () => { el.removeEventListener('scroll', sync); window.removeEventListener('resize', sync); };
  }, []);
  useEffect(() => {
    // block:'nearest' 是承重的:默认值会连页面一起纵向滚动,进页面就跳一下。
    chipRow.current?.querySelector('[data-active="true"]')
      ?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [histType]);

  const totalPages = Math.ceil(hTotal / PAGE_SIZE);
  const displayRows = useMemo(() => aggregateRealtimeRebate(history, t.tzOffsetMin), [history, t.tzOffsetMin]);
  const hasMore = history.length < hTotal;

  // 移动端往下滑到底就加载下一页。用 IntersectionObserver 而不是监听 scroll:
  // 后者每帧都要算位置,而且这一页是普通文档流滚动,拿不到稳定的"到底了"判据。
  //
  // **哨兵同时是一个可点的按钮**,这不是装饰:自动加载依赖 IntersectionObserver,
  // 而它在某些环境里根本不回调(2026-07-26 实测:无头浏览器窗格里对着一个明明在视口内的
  // 元素建观察者,回调一次都不来)。只做自动加载的话,这种环境下列表会**永远停在第一页,
  // 且没有任何提示** —— 玩家只会觉得"我就这么多记录"。点一下能加载,是这条路的兜底。
  const sentinel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!mobile || !hasMore || hError) return;
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => {
      // hLoading 这道闸很关键:哨兵进视口那一刻会连触发多次,没有它会一次并发拉三四页。
      if (entries[0].isIntersecting && !hLoading) loadHistory(hPage + 1, histType, 'append');
    }, { rootMargin: '200px' }); // 提前 200px 开始拉,滑到底时数据已经在了
    io.observe(el);
    return () => io.disconnect();
  }, [mobile, hasMore, hLoading, hPage, histType, loadHistory, hError]);

  return (
    <div className="nfgg-wallet-records glass rounded-3xl p-5 lg:p-6">
      <div ref={chipRow} className="au-chiprow" data-more={chipMore}>
        {FILTERS.map((c) => (
          <button type="button" key={c.v} className="au-seg" data-outline="true" data-active={histType === c.v} onClick={() => setHistType(c.v)}>{c.l}</button>
        ))}
      </div>
      <p className="mt-2 text-xs lg:hidden" style={{ color: 'var(--au-sub)' }}>共 {hTotal} 条 · 已加载 {history.length} 条</p>
      {/* 电脑端筛选行(原型 `.txhead`):左边类型(与手机同一份 FILTERS、同一个 state),右边状态(只画,点了「正在接入」)。
          手机那一行 `.au-chiprow` 在电脑端由 wallet.css 藏起来;条数挪进底部分页条。 */}
      <div className="pc-tx-head hidden lg:flex">
        <div className="pc-mem-chips2" role="group" aria-label="按类型筛选">
          {FILTERS.map((c) => (
            <button type="button" key={c.v} className="pc-mem-chip" data-on={histType === c.v} onClick={() => setHistType(c.v)}>{c.l}</button>
          ))}
        </div>
        <span className="pc-sp" />
        <div className="pc-mem-chips2" role="group" aria-label="按状态筛选">
          <button type="button" className="pc-mem-chip" data-on="true">全部状态</button>
          {PC_STATUS_CHIPS.map((l) => (
            <button type="button" key={l} className="pc-mem-chip" data-on="false"
              onClick={() => openComingSoon({ feature: '按状态筛选', description: '按「审核中 / 打款中 / 已完成 / 已退回」筛选交易记录正在接入。现在可以先按类型筛「提现」,每一笔的状态都写在最右一列。' })}>
              {l}
            </button>
          ))}
        </div>
      </div>

      {hError && history.length > 0 && hRetry && (
        <HistoryFailure error={hError} compact onRetry={() => loadHistory(hRetry.page, hRetry.type, hRetry.mode)} />
      )}

      {history.length === 0 ? (
        hLoading ? <HistorySkeleton />
          : hError && hRetry ? <><HistoryFailure error={hError} onRetry={() => loadHistory(hRetry.page, hRetry.type, hRetry.mode)} /><div className="hidden py-12 text-center text-sm lg:block" style={{ color: 'var(--au-sub)' }}>暂时无法读取记录</div></>
            : <HistoryEmpty filtered={!!histType} onAll={() => setHistType('')} />
      ) : (
        <>
          {/* 移动端:卡片流 */}
          <div className="nfgg-record-list mt-3 space-y-2.5 lg:hidden">
            {displayRows.map((r) => ('agg' in r ? <AggCard key={r.id} r={r} /> : <RecordCard key={r.id} h={r} />))}
          </div>

          {/* 桌面端:行式列表 —— 原型 NFGG-PC-交易记录 的 6 列表(类型 | 金额 | 变动后余额 | 时间 | 编号 | 状态),
              游戏名 / 渠道并进「类型」那一格的小字;有补充信息的行点一下展开(原型 `tr.exp` + `.txd`)。
              「有没有补充信息」仍只走 `hasDetailOf`,编号那一格仍只走 `refCellOf`(与手机小卡同一份判定)。 */}
          <div className="mt-3 hidden overflow-x-auto lg:block">
            <table className="pc-mem-tbl">
              <thead><tr>
                <th>类型</th><th className="pc-num">金额(USD)</th><th className="pc-num">变动后余额</th>
                <th>时间</th><th>编号</th><th />
              </tr></thead>
              <tbody>
                {displayRows.map((r) => {
                  if ('agg' in r) return <AggTr key={r.id} r={r} />;
                  const h = r;
                  const cell = refCellOf(h);
                  const hasDetail = hasDetailOf(h);
                  const open = hasDetail && openRows.has(h.id);
                  const st = pcStatusOf(h);
                  return (
                  <Fragment key={h.id}>
                  <tr data-expandable={hasDetail} data-open={open} aria-expanded={hasDetail ? open : undefined}
                    onClick={hasDetail ? () => toggleRow(h.id) : undefined}>
                    <td>
                      <div className="pc-tx-ty">
                        <span className="pc-ic" aria-hidden>{pcRecordEmojiOf(h)}</span>
                        <div className="min-w-0"><b>{h.kind}</b><small>{h.game || h.networkLabel || h.source || '—'}</small></div>
                      </div>
                    </td>
                    <td className={`pc-num ${h.direction === 'in' ? 'pc-up' : 'pc-dn'}`}>{h.direction === 'in' ? '+' : ''}{formatUsd(h.amount)}</td>
                    <td className="pc-num">{formatUsd(h.balanceAfter)}</td>
                    <td className="pc-mut">{t.short(h.createdAt)}</td>
                    <td data-ref-kind={h.refKind}>
                      {cell ? (
                        <span className="pc-tx-no inline-flex items-center gap-1 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          {cell.label && <span>{cell.label}</span>}
                          <span className="tabular-nums">{cell.text}</span>
                          {cell.copy && <CopyButton value={cell.copy} />}
                        </span>
                      ) : <span className="pc-tx-no">—</span>}
                    </td>
                    <td>{st ? <span className="pc-mem-st" data-tone={st.tone}>{st.label}</span> : <span className="pc-mut">—</span>}</td>
                  </tr>
                  {open && (
                    <tr>
                      <td colSpan={6} style={{ padding: 0 }}>
                        <div className="pc-txd"><DetailBits h={h} /></div>
                      </td>
                    </tr>
                  )}
                  </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* 移动端:滑到底自动加载(2026-07-26 用户定)。哨兵放在列表后面,
          它进视口就拉下一页;全部加载完换成一句收尾文案,免得玩家以为还在转。 */}
      {hasMore && !hError && (
        <button
          type="button"
          ref={sentinel}
          onClick={() => { if (!hLoading) loadHistory(hPage + 1, histType, 'append'); }}
          disabled={hLoading}
          className="nfgg-record-loader mt-4 w-full py-3 text-center text-xs lg:hidden"
          style={{ color: 'var(--au-sub)' }}
        >
          {hLoading ? '加载中…' : '上滑加载更多'}
        </button>
      )}
      {!hasMore && history.length > 0 && (
        <p className="nfgg-record-loader mt-4 py-3 text-center text-xs lg:hidden" style={{ color: 'var(--au-sub)' }}>已经到底了 · 共 {hTotal} 条</p>
      )}

      {/* 桌面端仍是翻页:一屏放得下一整页,翻页比无限滚动更好定位。
          形态照原型 `.pager`:左「共 N 条 · 第 x / y 页」,右上一页 / 下一页;只有一页时按钮置灰但条仍在。 */}
      {hTotal > 0 && (
        <div className="pc-mem-pager mt-4 hidden items-center justify-end gap-2 lg:flex">
          <span>共 {hTotal} 条 · 第 {hPage + 1} / {Math.max(1, totalPages)} 页</span>
          <div className="pc-pg">
            <button type="button" disabled={hPage === 0 || hLoading} onClick={() => loadHistory(hPage - 1, histType)}>上一页</button>
            <button type="button" disabled={(hPage + 1) * PAGE_SIZE >= hTotal || hLoading} onClick={() => loadHistory(hPage + 1, histType)}>下一页</button>
          </div>
        </div>
      )}
    </div>
  );
}

function HistorySkeleton() {
  return (
    <>
      <div className="nfgg-record-skeleton mt-3 lg:hidden" aria-label="交易记录加载中">
        <i /><i /><i />
      </div>
      {/* 电脑端加载态(原型 pstate.loading 的骨架)。改版前电脑端这一刻是空白。 */}
      <div className="mt-3 hidden space-y-2 lg:block" aria-label="交易记录加载中">
        <div className="pc-mem-skel h-11" /><div className="pc-mem-skel h-11" /><div className="pc-mem-skel h-11" />
      </div>
    </>
  );
}

function HistoryEmpty({ filtered, onAll }: { filtered: boolean; onAll: () => void }) {
  return (
    <div className="nfgg-record-empty py-10 text-center lg:py-12">
      <DollarOutlined aria-hidden />
      <b>{filtered ? '这个分类下还没有记录' : '还没有任何交易'}</b>
      <span>{filtered ? '换一个分类看看，或者回到「全部」。' : '充值之后，余额的每一次变动都会记在这里。'}</span>
      {filtered
        ? <button type="button" onClick={onAll}>看全部</button>
        : <Link href="/wallet/deposit">去充值</Link>}
    </div>
  );
}

function HistoryFailure({ error, onRetry, compact = false }: {
  error: HistoryError; onRetry: () => void; compact?: boolean;
}) {
  const [now, setNow] = useState(0);
  useEffect(() => {
    const current = Date.now(); setNow(current);
    if (!error.retryAt || error.retryAt <= current) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [error.retryAt]);
  const seconds = error.retryAt ? Math.max(0, Math.ceil((error.retryAt - (now || Date.now())) / 1000)) : 0;
  const auth = error.status === 401;
  const forbidden = error.status === 403;
  const limited = error.status === 429;
  const other4xx = typeof error.status === 'number' && error.status >= 400 && error.status < 500 && !auth && !forbidden && !limited;
  const retryable = error.status === 'network' || (typeof error.status === 'number' && error.status >= 500) || limited;
  const title = auth ? '登录已过期' : forbidden ? '没有访问权限' : limited ? '请求太频繁' : other4xx ? '请求未被接受' : error.status === 'network' ? '网络没连上' : '服务端开了小差';
  const description = auth
    ? '登录状态已失效，重新登录后即可继续查看。'
    : forbidden
      ? '这一项当前不对你的账号开放，重复刷新不会改变结果，请联系客服。'
      : limited
        ? (seconds > 0 ? `${seconds} 秒后可以重试；现在重试会延长等待。` : '现在可以重试。')
        : other4xx
          ? `服务端返回 ${error.status}，重复刷新不会改变结果，请联系客服。`
          : '网络或服务暂时不稳定；已加载的记录不会被清空。';
  return (
    <div className={`nfgg-record-failure lg:hidden ${compact ? 'is-compact' : ''}`} data-retry={retryable ? 'yes' : 'no'} role="alert">
      <span className="nfgg-record-failure-icon" aria-hidden>{retryable ? <NfggWarningOutlined /> : <LockOutlined />}</span>
      <div className="min-w-0 flex-1">
        <b>{title}</b>
        <p>{compact ? '交易记录没刷新成功。' : '交易记录没能加载出来。'}{description}{error.attempts > 0 ? ` 已自动重试 ${error.attempts} 次，之后不再自动重试。` : ''}</p>
      </div>
      {auth ? (
        <Link href="/login">去登录</Link>
      ) : forbidden || other4xx ? (
        <button type="button" onClick={openSupport}><CustomerServiceOutlined /> 联系客服</button>
      ) : retryable ? (
        <button type="button" onClick={onRetry} disabled={seconds > 0}><ReloadOutlined /> {seconds > 0 ? `${seconds} 秒` : '重试'}</button>
      ) : null}
    </div>
  );
}

// 桌面聚合行:当日实时返水累计一条,点「明细」跳 VIP 页返水明细。列与上面的 6 列表对齐。
function AggTr({ r }: { r: AggRow }) {
  const t = useSiteTime();

  return (
    <tr>
      <td>
        <div className="pc-tx-ty">
          <span className="pc-ic" aria-hidden>💧</span>
          <div className="min-w-0"><b>VIP 返水 · 当日累计</b><small>{r.count} 笔实时返水</small></div>
        </div>
      </td>
      <td className="pc-num pc-up">+{formatUsd(r.amount)}</td>
      <td className="pc-num">{formatUsd(r.balanceAfter)}</td>
      <td className="pc-mut">{t.date(r.createdAt)}</td>
      <td><a href="/vip" className="pc-tx-no" style={{ color: 'var(--p2)' }}>明细 →</a></td>
      <td><span className="pc-mem-st" data-tone="ok">已完成</span></td>
    </tr>
  );
}
// 移动聚合卡。
function AggCard({ r }: { r: AggRow }) {
  return (
    <a href="/vip" className="glass-thin block rounded-2xl p-3.5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <span className="rounded-pill px-2 py-0.5 text-xs" style={{ background: 'var(--au-chip)', color: 'var(--au-ink)' }}>VIP 返水 · 当日累计</span>
          <p className="mt-1 text-xs" style={{ color: 'var(--au-sub)' }}>{r.count} 笔实时返水 · 明细 →</p>
        </div>
        <span className="font-mono text-sm font-bold tabular-nums" style={{ color: 'var(--au-up)' }}>+{formatUsd(r.amount)}</span>
      </div>
    </a>
  );
}

/** 一笔记录的图标。电脑端表格与手机小卡共用这一份(按记账类型分)。 */
function recordIconOf(type: HistoryItem['type']) {
  return type === 'DEPOSIT' ? <ArrowDownOutlined />
    : type === 'WITHDRAWAL' ? <ArrowUpOutlined />
      : type === 'BET' ? <ThunderboltOutlined />
        : type === 'PAYOUT' ? <TrophyOutlined /> : <DollarOutlined />;
}
/**
 * 电脑端表格「类型」那一格的小图标:照原型用 emoji(PO 2026-09-23 拍板电脑端小图标照原型;
 * 原型 `TY` 表:充值 ⬇️ · 提现 ⬆️ · 游戏 🎮 · VIP/返水 💧 · 奖励/其它 🎁)。
 * 分档只读已有字段(记账类型 + 返水标记),不新造口径;手机小卡仍用上面那份线条图标。
 */
function pcRecordEmojiOf(h: HistoryItem): string {
  if (h.type === 'DEPOSIT') return '⬇️';
  if (h.type === 'WITHDRAWAL') return '⬆️';
  if (h.type === 'BET' || h.type === 'PAYOUT') return '🎮';
  return h.reason === 'rebate' ? '💧' : '🎁';
}

/**
 * 电脑端表格最右那一列(原型的状态胶囊)。**只转写已有的状态,不新造口径**:
 * 提现按 `withdrawalStatusPill`(与手机那枚胶囊同一张表)换色;认不出的提现状态写「—」,不猜。
 * 其余类型是已经记进账本的一笔 —— PRD 2026-09-23 §-1 第 7 条的口径:「只有提现流水有会变的状态,
 * 充值到账才记账、游戏 / 其它没有状态」—— 所以它们一律「已完成」。
 */
function pcStatusOf(h: HistoryItem): { label: string; tone: 'ok' | 'wait' | 'run' | 'bad' | 'mut' } | null {
  if (h.type !== 'WITHDRAWAL') return { label: '已完成', tone: 'ok' };
  const wp = withdrawalStatusPill(h.withdrawalStatus);
  if (!wp) return null;
  const tone = h.withdrawalStatus === 'PENDING' ? 'wait'
    : h.withdrawalStatus === 'PROCESSING' ? 'run'
      : h.withdrawalStatus === 'COMPLETED' ? 'ok' : 'bad';
  return { label: wp.label, tone };
}

function StatusPill({ wp }: { wp: { label: string; color: string } }) {
  return <span className="rounded-pill px-2 py-0.5 text-xs font-medium" style={{ background: `color-mix(in srgb, ${wp.color} 15%, transparent)`, color: wp.color }}>{wp.label}</span>;
}

/** 这一笔有没有可展开的补充信息。**判定只有这一份** ——
 *  原来桌面表格与移动小卡各写了一遍同样的表达式,往里加字段时只会想起改一处,
 *  表现是「一种屏宽看得到、另一种永远看不到」,而两边单看都对(本项目已栽过同型)。 */
function hasDetailOf(h: HistoryItem): boolean {
  return !!(h.source || h.network || h.txHash || h.toAddress || h.rejectNote || h.reverseNote || payoutNote(h.payoutStatus));
}

function hasExpandableDetailOf(h: HistoryItem): boolean {
  return [h.source, h.network, h.txHash, h.toAddress, payoutNote(h.payoutStatus)].some(Boolean);
}

function payoutNote(status?: string | null): string | null {
  switch (status) {
    case 'QUEUED': return '已通过审核，排队等待链上打款。';
    case 'SENT': return '已在链上广播，等待网络确认。';
    case 'CONFIRMED': return '链上已确认（收款地址、币种、金额都已核对）。';
    case 'FAILED': return '打款失败，这笔钱已经退回你的余额。';
    case 'STALLED': return '打款卡住了——钱还没出去，也还没退回你的余额，运营正在处理。';
    case 'DISPUTED': return '这一单待人工核实，暂时不会自动推进。等得久了可以找客服报这个提现单号。';
    default: return null;
  }
}

// 「编号」那一格的判定搬到了 `lib/walletRefCell`(2026-10-03,后台会员账变共用);这里再导出,调用点不变。

function DetailBits({ h }: { h: HistoryItem }) {
  const payout = payoutNote(h.payoutStatus);
  return (
    <div className="nfgg-record-bits">
      {/* 冲正原因(2026-08-31 盘点 #10):钱从玩家账上扣走了,不给原因他只看到一笔
          无法解释的扣款 —— 与上面那条「退回原因」是同一判据,当初只做了提现那一半。 */}
      {h.reverseNote && (
        <span className="mr-3">冲正原因 <span style={{ color: 'var(--au-ink)' }}>{h.reverseNote}</span></span>
      )}
      {h.rejectNote && (
        <span className="mr-3">退回原因 <span style={{ color: 'var(--au-ink)' }}>{h.rejectNote}</span></span>
      )}
      {h.source && <span className="mr-3">来源 <span style={{ color: 'var(--au-ink)' }}>{h.source}</span></span>}
      {h.networkLabel && <span className="mr-3">链 <span style={{ color: 'var(--au-ink)' }}>{h.networkLabel}</span></span>}
      {h.toAddress && <span className="mr-3 font-mono">地址 {h.addressUrl ? <a href={h.addressUrl} target="_blank" rel="noreferrer" style={{ color: 'var(--au-tag)' }}>{shortHex(h.toAddress)}</a> : shortHex(h.toAddress)}</span>}
      {h.txHash && <span className="font-mono">交易 {h.txUrl ? <a href={h.txUrl} target="_blank" rel="noreferrer" style={{ color: 'var(--au-tag)' }}>{shortHex(h.txHash)}</a> : shortHex(h.txHash)}</span>}
      {payout && <span className="nfgg-record-payout">出款 <span style={{ color: 'var(--au-ink)' }}>{payout}</span></span>}
    </div>
  );
}

// 移动端一笔记录 = 一张玻璃小卡。
function RecordCard({ h }: { h: HistoryItem }) {
  const t = useSiteTime();
  const [open, setOpen] = useState(false);

  const wp = withdrawalStatusPill(h.withdrawalStatus);
  const cell = refCellOf(h);
  const hasDetail = hasExpandableDetailOf(h);
  const icon = recordIconOf(h.type);
  return (
    <div className="nfgg-record-card glass-thin" data-open={open} data-type={h.type}>
      <span className="nfgg-record-icon" aria-hidden>{icon}</span>
      <div className="nfgg-record-main">
        <div className="min-w-0">
          {/* 版式照设计稿「交易记录」;⚠️ `StatusPill` **必须留着** —— 它是提现那一笔现在到哪一步了
              (待审核 / 已打款 / 被拒),设计稿那一版把它整个丢掉了,玩家会看不出自己的提现卡在哪。 */}
          <div className="nfgg-record-title">
            <b>{h.kind}</b>{h.game ? <span>{h.game}</span> : null}
            {wp && <StatusPill wp={wp} />}
          </div>
          <div className="nfgg-record-meta">
            {wp && <StatusPill wp={wp} />}
            {cell && (
              <span className="nfgg-record-ref" data-ref-kind={h.refKind}>
                <span>{cell.text}</span>
                {cell.copy && <CopyButton value={cell.copy} label="" />}
              </span>
            )}
          </div>
          <time className="nfgg-record-time">{t.dateTime(h.createdAt)}</time>
        </div>
        {h.reverseNote && <div className="nfgg-record-note"><b>冲正原因：</b>{h.reverseNote}</div>}
        {h.rejectNote && <div className="nfgg-record-note"><b>退回原因：</b>{h.rejectNote}</div>}
        {open && hasDetail && <DetailBits h={h} />}
      </div>
      <div className="nfgg-record-right">
        <div className="font-mono text-base font-bold tabular-nums" style={{ color: h.direction === 'in' ? 'var(--au-up)' : 'var(--au-down)' }}>{h.direction === 'in' ? '+' : ''}{formatUsd(h.amount)}</div>
        <div className="nfgg-record-balance">余额 {formatUsd(h.balanceAfter)}</div>
        {hasDetail && <button type="button" onClick={() => setOpen((v) => !v)}>{open ? '收起' : '详情'}</button>}
      </div>
    </div>
  );
}
