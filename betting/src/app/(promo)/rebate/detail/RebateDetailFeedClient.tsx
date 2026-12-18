'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSiteTime } from '@/components/aurora/SiteTime';
import { formatUsdCents } from '@/lib/money';
import { NfggWarningOutlined } from '@/components/ui/icons';
import {
  groupRebateByDay, completeRebateDays, type RebateDetailRow,
} from '@/lib/rebateDetailSpec';
import { Empty, RebateDayHeader, RebateRowItem, fmtDateTime, pct } from '../../vip/shared';

// 返水明细(手机端独立页)的列表 —— **无限滚动,没有翻页控件**。
// PRD `docs/prd/2026-09-12-rebate-detail-page.md`。桌面端 `/rebate` 那一页仍是
// 「最近 300 条 + 上一页/下一页」(两套取数、一份口径,见 PRD §12)。
//
// ⚠️ 只 import **纯层** `rebateDetailSpec`,绝不 import `rebateDetailFeed`(那层引 prisma)——
// 后者会被 `test/clientBundleSafety.test.ts` 拦下,而那道守卫是一次生产停机换来的。
//
// ── 三件只有"在真手机上滑"才看得见的事 ──────────────────────────────────────
// ① **空批不许交给滚动哨兵**:筛某个场馆时服务端按时间窗往回找,一次请求可能一行都没取到
//    (那段时间窗里这个场馆没玩过)。高度不变 → 哨兵不再进视口 → 加载**悄悄停住**,
//    而屏幕上与"到底了"一模一样。所以一次「加载更多」动作在**内部**续,直到拿到行或到底;
//    真的连着 5 次都空,就换成一个可点的按钮(不再自己空转)。
// ② **失败之后要能继续**:保留已加载的行,底部换成「加载失败,重试」,并**停掉自动加载** ——
//    否则弱网下哨兵会一直打接口。自动与手动共用同一个 `load`。
// ③ **只渲染"完整的天"**:判定在纯层(`completeRebateDays`)。渲染了才算完整,
//    所以每天的「当日 +$X」是那一天的真实合计,不会随下滑往上跳。

export interface RebateVenueChipView { key: string; name: string }

export interface RebateFeedPage {
  rows: RebateDetailRow[];
  /** 实际生效的场馆筛选(服务端回报;传了无效 key 时会回落成 null)。 */
  venue: string | null;
  nextCursor: string | null;
  hasMore: boolean;
  venues?: RebateVenueChipView[];
  /** **那一天的完整合计**(分),只有首批给、只给最新那一天 —— 见 `rebateDetailFeed.rebateDayTotal`。
   *  没有它的话,最新那一天显示的是"已加载行之和",玩家第一眼看到的今日返水会偏小。 */
  dayTotals?: Record<string, string>;
}

interface ClaimRecord { at: string; amountCents: string }

/** 领取记录的条数上限,与 `/api/vip/rebate/claim` 的 `getUserLedgerHistory({ limit })` 同值。
 *  **这个截断本来一个字都没提示**(搬进一个号称"能拉到底"的页面会更像缺陷),所以补一句。
 *  真要做分页是另一单(PRD §2 非目标)。 */
const CLAIM_LIMIT = 100;

/** 一次「加载更多」动作内部最多续几次空窗。到了还空 = 换成手动按钮,不再自己空转。 */
const MAX_EMPTY_HOPS = 5;

type LoadErrorCode = number | 'network' | null;

export function RebateDetailFeedClient({ initial, initialError = false }: { initial: RebateFeedPage; initialError?: boolean }) {
  const t = useSiteTime();
  const [tab, setTab] = useState<'detail' | 'claims'>('detail');

  const [rows, setRows] = useState<RebateDetailRow[]>(initial.rows);
  const [cursor, setCursor] = useState<string | null>(initial.nextCursor);
  const [hasMore, setHasMore] = useState(initial.hasMore);
  const [venue, setVenue] = useState<string | null>(initial.venue);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(initialError);
  const [errCode, setErrCode] = useState<LoadErrorCode>(initialError ? 500 : null);
  /** 连着好几次空窗之后停下来等玩家点 —— 见文件头 ①。 */
  const [stalled, setStalled] = useState(false);
  const venues = initial.venues ?? [];
  /** 首批给的权威合计。换场馆时要换成新的那一份(合计是按场馆算的)。 */
  const [dayTotals, setDayTotals] = useState<Record<string, string> | undefined>(initial.dayTotals);

  const sentinel = useRef<HTMLDivElement>(null);
  /** 取数中的标记用 ref 而不是 state:哨兵回调拿到的闭包可能是上一拍的,用 state 会重复发请求。 */
  const loading = useRef(false);

  const load = useCallback(async (reset?: { venueKey: string | null }) => {
    if (loading.current) return;
    loading.current = true;
    setBusy(true);
    setErr(false);
    setErrCode(null);
    setStalled(false);
    const v = reset ? reset.venueKey : venue;
    let cur = reset ? null : cursor;
    try {
      let acc: RebateDetailRow[] = [];
      let next: string | null = null;
      let more = false;
      let effective: string | null = v;
      let firstPage: RebateFeedPage | null = null;
      for (let hop = 0; hop < MAX_EMPTY_HOPS; hop++) {
        const qs = new URLSearchParams();
        if (cur) qs.set('cursor', cur);
        if (v) qs.set('venue', v);
        const response = await fetch(`/api/vip/rebate/detail?${qs.toString()}`);
        if (!response.ok) throw Object.assign(new Error('加载失败'), { status: response.status });
        const json = await response.json();
        if (!json.ok) throw Object.assign(new Error('加载失败'), { status: response.status || 500 });
        const d = json.data as RebateFeedPage;
        if (firstPage === null) firstPage = d;
        acc = acc.concat(d.rows);
        next = d.nextCursor;
        more = d.hasMore;
        effective = d.venue;
        // 拿到东西了,或者真的到底了 → 这次动作完成。
        if (d.rows.length > 0 || !d.hasMore) break;
        cur = d.nextCursor; // 空窗:继续往更早找(不交给哨兵)
      }
      setRows((prev) => (reset ? acc : prev.concat(acc)));
      setCursor(next);
      setHasMore(more);
      if (reset) {
        setVenue(effective);
        // **权威合计是按场馆算的** —— 换了场馆还用旧的那份,那一天会显示上一个场馆的合计。
        // 服务端在 reset(无游标)那一批才给,所以这里一定拿到的是新的。
        setDayTotals(firstPage?.dayTotals);
      }
      // 续满了还是一行都没有 → 别再自动转,让玩家决定
      if (acc.length === 0 && more) setStalled(true);
    } catch (cause) {
      setErr(true); // 自动加载随之停掉(哨兵的 effect 依赖 err),留手动重试
      setErrCode(cause instanceof TypeError ? 'network' : errorStatus(cause));
    } finally {
      loading.current = false;
      setBusy(false);
    }
  }, [cursor, venue]);

  // 滚动到底自动续。**「加载更多」按钮是兜底,不是装饰** —— `IntersectionObserver`
  // 在某些环境里对视口内的元素一次回调都不来(2026-07-26 实测),只做自动加载的话
  // 那些环境下列表永远停在第一批且零提示,玩家只会以为"就这么多"。
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasMore || err || stalled) return;
    const io = new IntersectionObserver((es) => { if (es[0]?.isIntersecting) void load(); }, { rootMargin: '240px' });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, err, stalled, load]);

  const pickVenue = (key: string | null) => {
    if (busy) return;
    // 换场馆 = 清空已加载的行、游标回到第一批(混着累加会把两个场馆的行拌在一起)。
    setRows([]);
    setCursor(null);
    setHasMore(true);
    void load({ venueKey: key });
  };

  // 第三个参数是**权威合计**:最新那一天用服务端算的那一整天真值,不用"已加载行之和"
  // —— 否则玩家第一眼看到的今日返水偏小(实测 $100 vs 真值 $500)。
  const allDays = groupRebateByDay(rows, t.tzOffsetMin, dayTotals);
  const days = completeRebateDays(
    allDays,
    { hasMore, tzOffsetMin: t.tzOffsetMin },
  );

  const loadedTotal = rows.reduce((sum, row) => sum + BigInt(row.rebateCents), 0n);
  const realtimeTotal = rows.reduce((sum, row) => row.mode === 'realtime' ? sum + BigInt(row.rebateCents) : sum, 0n);
  const todayKey = t.date(Date.now());
  const today = allDays.find((day) => day.day === todayKey) ?? null;
  const todayAuthoritative = Boolean(today && dayTotals && today.day in dayTotals);

  return (
    <div className="nfgg-rebate-detail glass rounded-3xl p-5 sm:p-6">
      {/* 电脑端顶部一行(2026-09-23 PC 改版,原型 `NFGG-PC-返水明细` 的 `.ptop`):左边两档切换,右边场馆下拉。
          勘误(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop §3.2 第 10 条):原来电脑端场馆筛选是一行胶囊,照原型改成下拉;
          清单与取数一个字没动 —— 仍是「这个玩家全部玩过的场馆」(PO 2026-09-12 选 A),选中仍走 `pickVenue`。 */}
      <div className="pc-rd-top mb-3 hidden gap-1.5 lg:flex">
        <div className="pc-segs">
          <button type="button" data-active={tab === 'detail'} onClick={() => setTab('detail')}>返水明细</button>
          <button type="button" data-active={tab === 'claims'} onClick={() => setTab('claims')}>领取记录</button>
        </div>
        {tab === 'detail' && venues.length >= 1 && (
          <label className="pc-rd-venue">
            <span>场馆筛选</span>
            <select value={venue ?? ''} disabled={busy} onChange={(e) => pickVenue(e.target.value || null)}>
              <option value="">全部场馆</option>
              {venues.map((v) => <option key={v.key} value={v.key}>{v.name}</option>)}
            </select>
          </label>
        )}
      </div>

      <div className="hidden lg:block">
        {tab === 'claims' ? <ClaimRecords /> : (
          <>

          {days.length === 0 && !busy && !hasMore ? (
            <Empty text={venue ? '这个场馆暂无返水记录' : '暂无返水记录'} />
          ) : (
            <div>
              {days.map((d) => (
                <div key={d.day} className="pc-day">
                  <RebateDayHeader day={d.day} totalCents={d.totalCents} />
                  <div className="pc-feed">
                    {d.rows.map((r, i) => <RebateRowItem key={`${d.day}-${i}`} row={r} />)}
                  </div>
                </div>
              ))}
            </div>
          )}

          </>
        )}
      </div>

      <div className="nfgg-rebate-mobile lg:hidden">
        {tab === 'claims' ? (
          <section className="nfgg-rebate-claims">
            <div className="nfgg-rebate-claims-head">
              <div><b>领取记录</b><span>最近的返水领取流水</span></div>
              <button type="button" onClick={() => setTab('detail')}>返回明细</button>
            </div>
            <ClaimRecords />
          </section>
        ) : (
          <>
            {venues.length >= 1 && (
              <div className="nfgg-rebate-chips" role="tablist" aria-label="场馆筛选">
                <button type="button" role="tab" aria-selected={venue === null} data-active={venue === null} onClick={() => pickVenue(null)}>全部场馆</button>
                {venues.map((item) => (
                  <button key={item.key} type="button" role="tab" aria-selected={venue === item.key} data-active={venue === item.key} onClick={() => pickVenue(item.key)}>{item.name}</button>
                ))}
              </div>
            )}

            {rows.length > 0 && (
              <section className="nfgg-rebate-summary" aria-label="返水汇总">
                <div className="nfgg-rebate-summary-main">
                  <span>{today ? (todayAuthoritative ? '今日返水' : '今日返水（按已加载行算）') : '今天还没有返水'}</span>
                  <strong>{today ? formatUsdCents(today.totalCents) : '—'}</strong>
                </div>
                <div className="nfgg-rebate-summary-row">
                  <div><span>已加载合计</span><b>{formatUsdCents(loadedTotal)}</b></div>
                  <div><span>其中实时返水</span><b>{formatUsdCents(realtimeTotal)}</b></div>
                </div>
              </section>
            )}

            {err && rows.length === 0 ? (
              <MobileListState tone="error" title={errorTitle(errCode)} detail={errorDetail(errCode)} action={<button type="button" onClick={() => void load()}>重新加载</button>} />
            ) : busy && rows.length === 0 ? (
              <div className="nfgg-rebate-skeleton" aria-label="返水明细加载中"><i /><i /><i /></div>
            ) : days.length === 0 && !hasMore ? (
              <MobileListState title={venue ? '这个场馆还没有返水记录' : '暂无返水记录'} detail={venue ? '换一个场馆，或者查看全部场馆。' : '产生返水后，每一笔记录都会显示在这里。'} action={venue ? <button type="button" onClick={() => pickVenue(null)}>看全部场馆</button> : undefined} />
            ) : (
              <div className="nfgg-rebate-days">
                {days.map((day) => (
                  <section key={day.day} className="nfgg-rebate-day">
                    <div className="nfgg-rebate-day-head">
                      <b>{day.day}</b>
                      <span>{day.rows.length} 笔{dayTotals && day.day in dayTotals ? ' · 合计为服务端权威值' : ''}</span>
                      <strong>+{formatUsdCents(day.totalCents)}</strong>
                    </div>
                    <div className="nfgg-rebate-rows">
                      {day.rows.map((row, index) => <MobileRebateRow key={`${day.day}-${row.at}-${index}`} row={row} />)}
                    </div>
                  </section>
                ))}
              </div>
            )}
            {stalled && (
              <div className="nfgg-rebate-gap">
                <NfggWarningOutlined />
                <p>最近几个时间窗口没有这个场馆的记录，<b>正在往更早查找</b>。这不是已经到底。</p>
              </div>
            )}
          </>
        )}
      </div>

      {tab === 'detail' && (
        <div ref={sentinel} className="nfgg-rebate-loader pt-3 text-center">
          {err && rows.length > 0 ? (
            <div className="nfgg-rebate-load-error"><span>{errorTitle(errCode)}</span><button className="au-ghost" onClick={() => void load()}>加载失败,重试</button></div>
          ) : busy && rows.length > 0 ? (
            <div className="nfgg-rebate-loading"><i />加载中…</div>
          ) : stalled ? (
            <button className="au-ghost" onClick={() => void load()}>继续查找更早的记录</button>
          ) : hasMore && !(err && rows.length === 0) && !(busy && rows.length === 0) ? (
            <button className="au-ghost" onClick={() => void load()}>加载更多</button>
          ) : days.length > 0 && !err ? (
            <p>已经到底了 · 返水从你的第一笔有效投注开始记录</p>
          ) : null}
        </div>
      )}

      {tab === 'detail' && (
        <div className="nfgg-rebate-notes lg:hidden">
          <div className="nfgg-rebate-notice"><NfggWarningOutlined /><p>明细采用游标连续加载，边浏览边产生的新返水不会让记录重复或遗漏。<Link href="/wallet">看交易记录 →</Link></p></div>
          <button type="button" className="nfgg-rebate-claims-link" onClick={() => setTab('claims')}>查看领取记录 <span>→</span></button>
        </div>
      )}
    </div>
  );
}

function MobileRebateRow({ row }: { row: RebateDetailRow }) {
  const t = useSiteTime();
  const daily = row.mode === 'daily';
  const game = row.gameName ? [row.gameName, row.chipName].filter(Boolean).join(' · ') : null;
  return (
    <article className="nfgg-rebate-row">
      <div className="nfgg-rebate-row-main">
        <div className="nfgg-rebate-row-title"><b>{row.groupName}</b>{game && <span>{game}</span>}</div>
        <div className="nfgg-rebate-row-meta"><i data-mode={daily ? 'daily' : 'realtime'}>{daily ? '日结' : '实时'}</i><span>{daily ? `结算 ${row.dateKey ?? '—'} · 到账 ${t.short(row.at)}` : t.short(row.at)}</span></div>
      </div>
      <div className="nfgg-rebate-row-values">
        <strong>+{formatUsdCents(row.rebateCents)}</strong>
        <span>比例 {pct(row.rateBps)}</span>
        <span>有效投注 {row.turnoverCents == null ? '—' : formatUsdCents(row.turnoverCents)}</span>
      </div>
    </article>
  );
}

function MobileListState({ title, detail, tone = 'empty', action }: { title: string; detail: string; tone?: 'empty' | 'error'; action?: React.ReactNode }) {
  return (
    <div className="nfgg-rebate-state" data-tone={tone}>
      <NfggWarningOutlined />
      <b>{title}</b>
      <span>{detail}</span>
      {action}
    </div>
  );
}

function errorStatus(cause: unknown): number | null {
  if (!cause || typeof cause !== 'object' || !('status' in cause)) return null;
  return typeof cause.status === 'number' ? cause.status : null;
}

function errorTitle(code: LoadErrorCode): string {
  if (code === 'network') return '网络连接中断';
  if (code === 401) return '登录已过期';
  if (code === 403) return '暂时无法查看';
  if (code === 429) return '操作太频繁';
  if (code != null && code >= 500) return '服务暂时不可用';
  return '返水明细加载失败';
}

function errorDetail(code: LoadErrorCode): string {
  if (code === 'network') return '请检查网络连接后重试，已加载的记录不会丢失。';
  if (code === 401) return '请重新登录后继续查看返水明细。';
  if (code === 403) return '当前账号没有查看这部分记录的权限。';
  if (code === 429) return '请求过于频繁，请稍后再试。';
  return '没有拿到返水记录，请稍后重新加载。';
}

/** 领取记录。条数少(领取是手动动作),沿用 `/api/vip/rebate/claim` 的口径,不分页。 */
function ClaimRecords() {
  const t = useSiteTime();
  const [records, setRecords] = useState<ClaimRecord[] | null>(null);
  const [err, setErr] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch('/api/vip/rebate/claim')
      .then((r) => r.json())
      .then((json) => { if (alive) { if (json.ok) setRecords(json.data.claimRecords); else setErr(true); } })
      .catch(() => alive && setErr(true));
    return () => { alive = false; };
  }, []);

  if (err) return <p className="py-6 text-center text-sm" style={{ color: 'var(--au-down)' }}>领取记录加载失败。</p>;
  if (!records) return <div className="au-skel h-24 w-full rounded-2xl" />;
  if (records.length === 0) return <Empty text="暂无领取记录" />;
  return (
    <>
    {/* 电脑端(2026-09-23 PO 定照 PC 原型「领取记录」的 `.fi` 行);手机那一支原样在下面。 */}
    <div className="pc-feed hidden lg:flex">
      {records.map((r, i) => (
        <div key={i} className="pc-fi">
          <span className="pc-fi-ic" aria-hidden>💰</span>
          <div className="pc-fi-t"><b>返水领取</b><small>{fmtDateTime(r.at, t.tzOffsetMin)} · 直入可提现余额</small></div>
          <span className="pc-fi-amt">+{formatUsdCents(r.amountCents)}</span>
        </div>
      ))}
      {records.length >= CLAIM_LIMIT && <p className="pc-hint pt-1 text-center">仅展示最近 {CLAIM_LIMIT} 次领取</p>}
    </div>
    <div className="space-y-1.5 lg:hidden">
      {records.map((r, i) => (
        <div key={i} className="flex items-center gap-2 rounded-xl px-3 py-2 text-sm" style={{ background: 'var(--au-chip)' }}>
          <span className="font-mono text-xs tabular-nums" style={{ color: 'var(--au-sub)' }}>{fmtDateTime(r.at, t.tzOffsetMin)}</span>
          <span style={{ color: 'var(--au-ink)' }}>返水领取</span>
          <span className="ml-auto font-mono text-sm font-bold tabular-nums" style={{ color: 'var(--au-up)' }}>+{formatUsdCents(r.amountCents)}</span>
        </div>
      ))}
      {records.length >= CLAIM_LIMIT && (
        <p className="pt-1 text-center text-xs" style={{ color: 'var(--au-sub)' }}>仅展示最近 {CLAIM_LIMIT} 次领取</p>
      )}
    </div>
    </>
  );
}
