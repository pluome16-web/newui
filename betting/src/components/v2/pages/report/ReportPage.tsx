'use client';

import { useCallback, useState } from 'react';
import { formatUsd } from '@/lib/money';
import { signedUsd, STATS_TABS, type AccountStats, type StatsTabKey } from '@/lib/accountStatsView';
import { v2AccountStats } from '@/lib/v2/api';
import { V2Subpage } from '../../common/V2Subpage';
import { V2Card, V2Failed, V2Filters, V2Loading, V2Tip } from '../../common/V2Kit';
import { useV2Query } from '../../common/useV2Data';
import { ReportTrend } from './ReportTrend';

const PERIODS = STATS_TABS.map((t) => ({ v: t.key, l: t.label }));

/**
 * 盈亏报表(T01)。与旧站账户总览「我的数据」同一个接口、同一套写法(`lib/accountStatsView`),数字全是接口原值。
 * 没取到就只显示失败态,不显示 0。
 */
export function ReportPage() {
  const [period, setPeriod] = useState<StatsTabKey>('7d');
  const load = useCallback(() => v2AccountStats<AccountStats>(period), [period]);
  const { phase, data, error, retry } = useV2Query(load);
  return (
    <V2Subpage title="盈亏报表" right={{ label: '资金明细', action: 'info/资金明细' }}>
      <V2Filters label="统计周期" items={PERIODS} value={period} onChange={setPeriod} />
      {phase === 'failed' ? <V2Card><V2Failed error={error} onRetry={retry} /></V2Card>
        : !data ? <V2Card><V2Loading /></V2Card> : (
          <>
            <V2Card>
              <dl className="v2s-totals">
                <div><dt>有效投注</dt><dd>{formatUsd(data.bet)}</dd></div>
                <div><dt>净输赢</dt><dd>{signedUsd(data.net)}</dd></div>
                <div><dt>充值</dt><dd>{formatUsd(data.deposit)}</dd></div>
              </dl>
            </V2Card>
            <V2Card>
              {data.series.length > 0 ? <ReportTrend key={data.period} data={data} /> : <V2Tip>这段时间还没有走势可以看。</V2Tip>}
            </V2Card>
          </>
        )}
    </V2Subpage>
  );
}
