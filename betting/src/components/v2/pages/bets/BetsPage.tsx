'use client';

import { useCallback, useState } from 'react';
import { copyText } from '@/components/ui/clipboard';
import { useSiteTime } from '@/components/aurora/SiteTime';
import { formatUsd } from '@/lib/money';
import {
  betListView, BET_PERIOD_DEFAULT, BET_PERIODS, BET_STATUSES, BET_TYPES, BETS_RETENTION_NOTE, listPageOf,
  type BetListItem, type BetStatusKey, type BetTypeKey, type PlayerBetItem, type PlayerBetsPage,
} from '@/lib/playerBetView';
import { v2AccountBets } from '@/lib/v2/api';
import type { V2LoadPage } from '@/lib/v2/loader';
import { useV2Surfaces } from '../../common/V2Surfaces';
import { V2Subpage } from '../../common/V2Subpage';
import { V2Button, V2Card, V2Empty, V2Failed, V2Filters, V2ListFoot, V2Loading, V2Tip } from '../../common/V2Kit';
import { useV2BalanceChange, useV2List } from '../../common/useV2Data';

/**
 * 投注记录(T02)。状态、派彩、注单号与 AI 客服同一个读函数(`lib/betRecords`),这里只管外观;时间按站点时区。
 * 「没有记录」只在真的翻到底时说:翻到一次能查的上限时告诉玩家查到哪了,让他接着翻(`betListView`)。
 */
export function BetsPage() {
  const [type, setType] = useState<BetTypeKey>('all');
  const [status, setStatus] = useState<BetStatusKey>('all');
  const [days, setDays] = useState<string>(BET_PERIOD_DEFAULT);
  const load = useCallback<V2LoadPage<BetListItem, string>>(async (cursor) => {
    const r = await v2AccountBets<PlayerBetsPage>({ type, status, days, cursor });
    return r.ok ? { ok: true, data: listPageOf(r.data) } : r;
  }, [type, status, days]);
  const list = useV2List(load);
  // 按状态筛着时从头取:结算了的那笔要从「待结算」里消失,静默并入只会添、不会删。
  useV2BalanceChange(status === 'all' ? list.refresh : list.retry);

  const t = useSiteTime();
  const { bets, scannedTo, empty } = betListView(list.items, list.hasMore);
  const filtered = type !== 'all' || status !== 'all' || days !== BET_PERIOD_DEFAULT;
  const showAll = () => { setType('all'); setStatus('all'); setDays(BET_PERIOD_DEFAULT); };

  return (
    <V2Subpage title="投注记录" right={{ label: '资金明细', action: 'info/资金明细' }}>
      <V2Filters label="按类型筛选" items={BET_TYPES} value={type} onChange={setType} />
      <V2Filters label="按状态筛选" items={BET_STATUSES} value={status} onChange={setStatus} />
      <V2Filters label="按时间筛选" items={BET_PERIODS} value={days} onChange={setDays} />
      <V2Card>
        {list.phase === 'loading' ? <V2Loading />
          : list.phase === 'failed' ? <V2Failed error={list.error} onRetry={list.retry} />
            : empty ? (filtered
              ? <V2Empty title="这个条件下没有投注记录" text="换个类型、状态或时间看看。"><V2Button onClick={showAll}>看全部</V2Button></V2Empty>
              : <V2Empty title="还没有投注记录" text="下注之后，每一注都会记在这里。"><V2Button data-action="games/lottery">去看看游戏</V2Button></V2Empty>
            ) : (
              <>
                {bets.length > 0 ? <ul className="v2s-bets">{bets.map((b) => <BetRow key={b.id} b={b} />)}</ul> : null}
                {scannedTo ? (
                  <p className="v2s-bets-scan" role="status">
                    {bets.length > 0 ? '' : '还没找到符合条件的记录。'}已查到 {t.dateTime(scannedTo)}，更早的还没查完，点「加载更多」接着查。
                  </p>
                ) : null}
                <V2ListFoot list={{ ...list, more: list.moreState }} onMore={list.more} />
              </>
            )}
        <V2Tip>{BETS_RETENTION_NOTE}</V2Tip>
      </V2Card>
    </V2Subpage>
  );
}

function BetRow({ b }: { b: PlayerBetItem }) {
  const t = useSiteTime();
  const { notice } = useV2Surfaces();
  const [open, setOpen] = useState(false);
  const copy = async (text: string) => notice((await copyText(text)) ? '已复制' : '复制失败,请长按选择后复制');
  const up = b.profit !== null && !b.profit.startsWith('-') && !/^0\.0*$/.test(b.profit);
  return (
    <li className="v2s-bet" data-id={b.id}>
      <div className="v2s-bet-head">
        <b>{b.game}</b>
        <em data-group={b.group ?? undefined}>{b.status}</em>
      </div>
      <p className="v2s-bet-sub">{b.maker !== b.game ? <span>{b.maker}</span> : null}<time>{t.dateTime(b.createdAt)}</time></p>
      <dl className="v2s-bet-nums">
        <div><dt>投注额</dt><dd>{formatUsd(b.amount)}</dd></div>
        <div><dt>派彩</dt><dd>{formatUsd(b.payout)}</dd></div>
        <div><dt>盈亏</dt><dd data-up={up || undefined}>{b.profit === null ? '—' : `${up ? '+' : ''}${formatUsd(b.profit)}`}</dd></div>
      </dl>
      <p className="v2s-bet-line">
        {b.roundNo
          ? <>注单号 <i>{b.roundNo}</i><button type="button" className="v2s-bet-mini" aria-label="复制注单号" onClick={() => { void copy(b.roundNo!); }}>复制</button></>
          : '注单号 编号未分配'}
      </p>
      <p className="v2s-bet-line">
        投注内容 {b.content.length > 0
          ? <button type="button" className="v2s-bet-mini" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{open ? '收起' : '展开'}</button>
          : '—'}
      </p>
      {open ? <ul className="v2s-bet-content">{b.content.map((c, i) => <li key={i}>{c}</li>)}</ul> : null}
    </li>
  );
}
