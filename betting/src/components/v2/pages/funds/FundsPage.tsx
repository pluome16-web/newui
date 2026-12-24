'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { copyText } from '@/components/ui/clipboard';
import { useSiteTime } from '@/components/aurora/SiteTime';
import { formatUsd } from '@/lib/money';
import { refCellOf } from '@/lib/walletRefCell';
import {
  aggregateRealtimeRebate, hasExpandableDetailOf, HISTORY_FILTERS, HISTORY_POLL_MS, isWithdrawalInFlight, payoutNote, recordStatusOf, shortHex,
  type RebateAggRow, type WalletHistoryItem,
} from '@/lib/walletHistoryView';
import { v2WalletHistory } from '@/lib/v2/api';
import type { V2LoadPage } from '@/lib/v2/loader';
import { useV2Surfaces } from '../../common/V2Surfaces';
import { V2Subpage } from '../../common/V2Subpage';
import { V2Button, V2Card, V2Empty, V2Failed, V2Filters, V2ListFoot, V2Loading } from '../../common/V2Kit';
import { useV2BalanceChange, useV2List } from '../../common/useV2Data';

const PAGE_SIZE = 20;
type FilterKey = (typeof HISTORY_FILTERS)[number]['v'];

/**
 * 资金明细(T01)。与旧站「交易记录」同一个接口、同一份显示口径(`lib/walletHistoryView` · `lib/walletRefCell`),这里只管外观。
 * 时间按站点时区(外壳布局的 `SiteTimeProvider`)。有在途提现时按旧站的间隔静默刷新;余额变了(外壳监听)也刷新一次。
 * `initialType`:从别的页带着分类进来(充值页的「充值记录」→ `?type=deposit`,提款页的「提款记录」→ `?type=withdraw`)。
 */
export function FundsPage({ initialType = '' }: { initialType?: FilterKey }) {
  const t = useSiteTime();
  const [type, setType] = useState<FilterKey>(initialType);
  const load = useCallback<V2LoadPage<WalletHistoryItem, number>>(async (cursor) => {
    const offset = cursor ?? 0;
    const r = await v2WalletHistory<WalletHistoryItem>({ type, limit: PAGE_SIZE, offset });
    if (!r.ok) return r;
    const next = offset + PAGE_SIZE;
    return { ok: true, data: { items: r.data.items, total: r.data.total, next: next < r.data.total ? next : null } };
  }, [type]);
  const list = useV2List(load);
  const { refresh, items } = list;

  const inFlight = items.some(isWithdrawalInFlight);
  useEffect(() => {
    if (!inFlight) return;
    const id = setInterval(refresh, HISTORY_POLL_MS);
    return () => clearInterval(id);
  }, [inFlight, refresh]);

  useV2BalanceChange(refresh);

  const rows = useMemo(() => aggregateRealtimeRebate(items, t.tzOffsetMin), [items, t.tzOffsetMin]);

  return (
    <V2Subpage title="资金明细" right={{ label: '盈亏报表', action: 'info/盈亏报表' }}>
      <V2Filters label="按类型筛选" items={HISTORY_FILTERS} value={type} onChange={setType} />
      <V2Card>
        {list.phase === 'loading' ? <V2Loading />
          : list.phase === 'failed' ? <V2Failed error={list.error} onRetry={list.retry} />
            : rows.length === 0 ? (type
              ? <V2Empty title="这个分类下还没有记录" text="换一个分类看看，或者回到「全部」。"><V2Button onClick={() => setType('')}>看全部</V2Button></V2Empty>
              : <V2Empty title="还没有任何交易" text="充值之后，余额的每一次变动都会记在这里。"><V2Button data-action="wallet-deposit">去充值</V2Button></V2Empty>
            ) : (
              <>
                <ul className="v2s-records">
                  {rows.map((r) => ('agg' in r ? <AggRow key={r.id} r={r} /> : <RecordRow key={r.id} h={r} />))}
                </ul>
                <V2ListFoot list={{ ...list, more: list.moreState }} onMore={list.more} />
              </>
            )}
      </V2Card>
    </V2Subpage>
  );
}

function AggRow({ r }: { r: RebateAggRow }) {
  const t = useSiteTime();
  return (
    <li className="v2s-record">
      <div className="v2s-record-main">
        <b>VIP 返水 · 当日累计</b>
        <span>{r.count} 笔实时返水</span>
        <time>{t.date(r.createdAt)}</time>
      </div>
      <div className="v2s-record-side">
        <strong data-dir="in">+{formatUsd(r.amount)}</strong>
        <span>余额 {formatUsd(r.balanceAfter)}</span>
        <em data-tone="ok">已完成</em>
      </div>
    </li>
  );
}

function RecordRow({ h }: { h: WalletHistoryItem }) {
  const t = useSiteTime();
  const { notice } = useV2Surfaces();
  const [open, setOpen] = useState(false);
  const cell = refCellOf(h);
  const st = recordStatusOf(h);
  const sub = h.game || h.networkLabel || h.source;
  const copy = async (text: string) => notice((await copyText(text)) ? '已复制' : '复制失败,请长按选择后复制');
  return (
    <li className="v2s-record" data-id={h.id}>
      <div className="v2s-record-main">
        <b>{h.kind}</b>
        {sub ? <span>{sub}</span> : null}
        <time>{t.dateTime(h.createdAt)}</time>
      </div>
      <div className="v2s-record-side">
        <strong data-dir={h.direction}>{h.direction === 'in' ? '+' : ''}{formatUsd(h.amount)}</strong>
        <span>余额 {formatUsd(h.balanceAfter)}</span>
        {st ? <em data-tone={st.tone}>{st.label}</em> : <span>—</span>}
        {hasExpandableDetailOf(h) ? <button type="button" className="v2s-mini" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{open ? '收起' : '详情'}</button> : null}
      </div>
      {cell ? (
        <p className="v2s-record-ref">
          {cell.label ? `${cell.label} ` : ''}<i>{cell.text}</i>
          {cell.copy ? <button type="button" className="v2s-mini" aria-label={`复制${cell.label ?? '编号'}`} onClick={() => { void copy(cell.copy!); }}>复制</button> : null}
        </p>
      ) : null}
      {h.reverseNote ? <p className="v2s-record-note">冲正原因：{h.reverseNote}</p> : null}
      {h.rejectNote ? <p className="v2s-record-note">退回原因：{h.rejectNote}</p> : null}
      {open ? <Detail h={h} /> : null}
    </li>
  );
}

function Detail({ h }: { h: WalletHistoryItem }) {
  const payout = payoutNote(h.payoutStatus);
  const link = (text: string, url?: string | null) => (url ? <a href={url} target="_blank" rel="noreferrer">{text}</a> : text);
  return (
    <dl className="v2s-record-detail">
      {h.source ? <div><dt>来源</dt><dd>{h.source}</dd></div> : null}
      {h.networkLabel ? <div><dt>链</dt><dd>{h.networkLabel}</dd></div> : null}
      {h.toAddress ? <div><dt>地址</dt><dd>{link(shortHex(h.toAddress), h.addressUrl)}</dd></div> : null}
      {h.txHash ? <div><dt>交易</dt><dd>{link(shortHex(h.txHash), h.txUrl)}</dd></div> : null}
      {payout ? <div><dt>出款</dt><dd>{payout}</dd></div> : null}
    </dl>
  );
}
