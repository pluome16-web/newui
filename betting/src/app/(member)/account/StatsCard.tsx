'use client';
import { type PointerEvent, useCallback, useEffect, useId, useState } from 'react';
import { formatUsd } from '@/lib/money';
import { NfggStateCard } from '@/components/aurora/NfggStateCard';

const TABS = [
  { key: '7d', label: '近 7 天' },
  { key: '30d', label: '近 30 天' },
  { key: 'all', label: '累计' },
] as const;

type Period = (typeof TABS)[number]['key'];

interface StatPoint {
  key: string;
  label: string;
  bet: string;
  net: string;
  netPositive: boolean;
}

interface Stats {
  period: Period;
  granularity: 'day' | 'month';
  bet: string;
  net: string;
  netPositive: boolean;
  deposit: string;
  series: StatPoint[];
}

function isZero(value: string): boolean {
  return /^-?0(?:\.0+)?$/.test(value);
}

function signedUsd(value: string): string {
  const negative = value.startsWith('-');
  const prefix = isZero(value) ? '' : negative ? '−' : '+';
  return `${prefix}${formatUsd(negative ? value.slice(1) : value)}`;
}

function StatsDetails({ data }: { data: Stats }) {
  const id = useId().replace(/:/g, '');
  const [active, setActive] = useState<number | null>(null);
  const points = data.series;
  const n = Math.max(points.length, 1);
  const width = 320;
  const lineHeight = 96;
  const barHeight = 62;
  const zero = barHeight / 2;
  const step = width / n;
  const barWidth = Math.max(3, step - (n > 14 ? 1.5 : 4));
  const betValues = points.map((point) => Math.max(0, Number(point.bet) || 0));
  const netValues = points.map((point) => Number(point.net) || 0);
  const maxBet = Math.max(...betValues, 1) * 1.08;
  const maxNet = Math.max(...netValues.map(Math.abs), 1) * 1.15;
  const xAt = (index: number) => step * index + step / 2;
  const betY = (value: number) => lineHeight - (value / maxBet) * (lineHeight - 8);
  const linePoints = points.map((_, i) => `${xAt(i).toFixed(1)},${betY(betValues[i]).toFixed(1)}`).join(' ');
  const areaPath = points.length
    ? `M${xAt(0).toFixed(1)},${lineHeight} L${linePoints.split(' ').join(' L')} L${xAt(points.length - 1).toFixed(1)},${lineHeight} Z`
    : '';
  const last = points.at(-1);
  const picked = active === null ? null : points[active];
  const pickedX = active === null ? 0 : xAt(active);

  const pick = (event: PointerEvent<SVGSVGElement>) => {
    if (!points.length) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const index = Math.max(0, Math.min(points.length - 1, Math.floor(((event.clientX - rect.left) / rect.width) * points.length)));
    setActive(index);
  };

  return (
    <div className="account-stats-detail">
      <div className="account-stats-charts">
        <div className="account-stats-chart-panel">
          <div className="account-stats-chart-title">
            <b>有效投注</b><span>{data.granularity === 'month' ? '按月' : '按日'}</span>
            <strong>{last ? formatUsd(last.bet) : '—'}</strong>
          </div>
          <svg
            viewBox={`0 0 ${width} ${lineHeight}`}
            role="img"
            aria-label="有效投注趋势"
            onPointerMove={pick}
            onPointerDown={pick}
            onPointerLeave={() => setActive(null)}
            onPointerCancel={() => setActive(null)}
          >
            <defs>
              <linearGradient id={`${id}-bet-area`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="var(--au-tag)" stopOpacity=".26" />
                <stop offset="1" stopColor="var(--au-tag)" stopOpacity="0" />
              </linearGradient>
            </defs>
            <line x1="0" y1={lineHeight - 0.5} x2={width} y2={lineHeight - 0.5} className="account-chart-grid" />
            <line x1="0" y1="8" x2={width} y2="8" className="account-chart-grid account-chart-grid-dash" />
            {areaPath && <path d={areaPath} fill={`url(#${id}-bet-area)`} />}
            {linePoints && <polyline points={linePoints} className="account-chart-line" />}
            {last && (
              <circle cx={xAt(points.length - 1)} cy={betY(betValues.at(-1) ?? 0)} r="3.4" className="account-chart-last" />
            )}
            {picked && (
              <g>
                <line x1={pickedX} x2={pickedX} y1="0" y2={lineHeight} className="account-chart-cross" />
                <circle cx={pickedX} cy={betY(betValues[active!] ?? 0)} r="4" className="account-chart-picked" />
              </g>
            )}
          </svg>
        </div>

        <div className="account-stats-chart-panel">
          <div className="account-stats-chart-title">
            <b>净输赢</b><span>零轴上方为赢</span>
            <strong data-tone={last?.netPositive ? 'up' : 'down'}>{last ? signedUsd(last.net) : '—'}</strong>
          </div>
          <svg
            viewBox={`0 0 ${width} ${barHeight}`}
            role="img"
            aria-label="净输赢趋势，正值在零轴上方，负值在零轴下方并带斜纹"
            onPointerMove={pick}
            onPointerDown={pick}
            onPointerLeave={() => setActive(null)}
            onPointerCancel={() => setActive(null)}
          >
            <defs>
              <pattern id={`${id}-loss-hatch`} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <rect width="5" height="5" fill="var(--au-down)" />
                <rect width="1.5" height="5" fill="var(--au-glass-solid)" fillOpacity=".58" />
              </pattern>
            </defs>
            {points.map((point, index) => {
              const value = netValues[index];
              const height = Math.max(1.5, (Math.abs(value) / maxNet) * (zero - 6));
              return (
                <rect
                  key={point.key}
                  x={xAt(index) - barWidth / 2}
                  y={value >= 0 ? zero - height : zero}
                  width={barWidth}
                  height={height}
                  rx="1.5"
                  fill={value >= 0 ? 'var(--au-up)' : `url(#${id}-loss-hatch)`}
                />
              );
            })}
            <line x1="0" y1={zero} x2={width} y2={zero} className="account-chart-zero" />
            {picked && <line x1={pickedX} x2={pickedX} y1="0" y2={barHeight} className="account-chart-cross account-chart-cross-muted" />}
          </svg>
          {points.length > 0 && (
            <div className="account-stats-axis" aria-hidden>
              <span>{points[0].label}</span>
              <span>{points[Math.floor(points.length / 2)].label}</span>
              <span>{last?.label}</span>
            </div>
          )}
        </div>
      </div>

      {picked && (
        <div
          className="account-stats-tooltip"
          data-edge={active === 0 ? 'start' : active === points.length - 1 ? 'end' : 'middle'}
          style={{ left: `${(pickedX / width) * 100}%` }}
        >
          <span>{picked.label}</span>
          <div>投注 <b>{formatUsd(picked.bet)}</b></div>
          <div>净输赢 <b>{signedUsd(picked.net)}</b></div>
        </div>
      )}

      <div className="account-stats-table-wrap">
        <table className="account-stats-table">
          <thead><tr>
            <th>{data.granularity === 'month' ? '月份' : '日期'}</th>
            <th>有效投注</th>
            <th>净输赢</th>
          </tr></thead>
          <tbody>
            {points.slice(-6).reverse().map((point) => (
              <tr key={point.key}>
                <td>{point.label}</td>
                <td>{formatUsd(point.bet)}</td>
                <td data-tone={point.netPositive ? 'up' : 'down'}>{signedUsd(point.net)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function StatsCard() {
  const [period, setPeriod] = useState<Period>('7d');
  const [data, setData] = useState<Stats | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);

  const load = useCallback(async (nextPeriod: Period) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/account/stats?period=${nextPeriod}`, { cache: 'no-store' });
      const json = await res.json();
      if (!json.ok) throw new Error();
      setData(json.data as Stats);
      setFailed(false);
    } catch {
      // 保留上一批数据，并明确提示刷新失败，不把旧值伪装成新周期。
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(period); }, [load, period]);
  const current = data?.period === period ? data : null;
  const dash = <span className="account-stats-dash">—</span>;

  return (
    <section className="account-stats-section" aria-busy={loading}>
      <header className="account-stats-head">
        <h2>我的数据</h2>
        <div className="account-stats-tabs" role="group" aria-label="统计周期">
          {TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              aria-pressed={period === tab.key}
              data-active={period === tab.key}
              onClick={() => setPeriod(tab.key)}
            >{tab.label}</button>
          ))}
        </div>
      </header>

      <div className="account-stats-card glass" data-open={open}>
        <div className="account-stats-summary">
          <div><small>有效投注</small><b>{current ? formatUsd(current.bet) : dash}</b></div>
          <div><small>净输赢</small><b data-tone={current ? (current.netPositive ? 'up' : 'down') : undefined}>{current ? signedUsd(current.net) : dash}</b></div>
          <div><small>充值</small><b>{current ? formatUsd(current.deposit) : dash}</b></div>
        </div>

        {failed && (
          <div className="account-stats-error">
            <NfggStateCard
              compact
              tone="error"
              title="数据刷新失败"
              description={data ? '当前保留的是上次结果。' : '暂时无法读取你的统计数据。'}
              actionLabel="重试"
              onAction={() => load(period)}
            />
          </div>
        )}

        {open && current && <StatsDetails data={current} />}

        <button type="button" className="account-stats-more" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
          <span className="account-stats-more-content">
            {open ? '收起明细' : '展开明细'}
            <span className="account-stats-more-chevron" aria-hidden />
          </span>
        </button>
      </div>
    </section>
  );
}
