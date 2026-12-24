'use client';

import { useId, useState } from 'react';
import type { PointerEvent } from 'react';
import { formatUsd } from '@/lib/money';
import { recentStatPoints, signedUsd, statIndexAt, statsChartGeometry, type AccountStats } from '@/lib/accountStatsView';

/**
 * 走势:有效投注(折线)与净输赢(零轴柱)各一张图,不共用一根纵轴;净输赢为负的柱子带斜纹,不只靠颜色分。
 * 指到 / 点到某一天,两张图同时画指示线,上面那一行换成那一天的数;下面的表是最近几期的原数。
 */
export function ReportTrend({ data }: { data: AccountStats }) {
  const id = useId().replace(/:/g, '');
  const [active, setActive] = useState<number | null>(null);
  const points = data.series;
  const g = statsChartGeometry(points);
  const at = active ?? points.length - 1;
  const shown = points[at];
  const unit = data.granularity === 'month' ? '月份' : '日期';
  const pick = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    setActive(statIndexAt((e.clientX - box.left) / box.width, points.length));
  };
  const hover = { onPointerMove: pick, onPointerDown: pick, onPointerLeave: () => setActive(null), onPointerCancel: () => setActive(null) };
  const cross = (h: number) => (active === null ? null : <line x1={g.xAt(at)} x2={g.xAt(at)} y1="0" y2={h} className="v2s-chart-cross" />);
  return (
    <div className="v2s-trend">
      <div className="v2s-charts">
        <figure>
          <figcaption><b>有效投注</b><span>{shown.label}</span><strong>{formatUsd(shown.bet)}</strong></figcaption>
          <svg viewBox={`0 0 ${g.width} ${g.lineHeight}`} role="img" aria-label="有效投注趋势" {...hover}>
            <line x1="0" x2={g.width} y1={g.lineHeight - 0.5} y2={g.lineHeight - 0.5} className="v2s-chart-axis" />
            <path d={g.areaPath} className="v2s-chart-area" />
            <polyline points={g.linePoints} className="v2s-chart-line" />
            {cross(g.lineHeight)}
            <circle cx={g.xAt(at)} cy={g.betY(at)} r="4" className="v2s-chart-dot" />
          </svg>
        </figure>
        <figure>
          <figcaption><b>净输赢</b><span>{shown.label}</span><strong>{signedUsd(shown.net)}</strong></figcaption>
          <svg viewBox={`0 0 ${g.width} ${g.barHeight}`} role="img" aria-label="净输赢趋势,零轴上方为赢,下方为输并带斜纹" {...hover}>
            <defs>
              <pattern id={`${id}-loss`} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <rect width="5" height="5" className="v2s-chart-loss" /><rect width="1.5" height="5" fill="#fff" fillOpacity=".6" />
              </pattern>
            </defs>
            {g.bars.map((b) => (
              <rect key={b.key} x={b.x} y={b.y} width={b.width} height={b.height} rx="1.5" className="v2s-chart-win" style={b.positive ? undefined : { fill: `url(#${id}-loss)` }} />
            ))}
            <line x1="0" x2={g.width} y1={g.zero} y2={g.zero} className="v2s-chart-axis" />
            {cross(g.barHeight)}
          </svg>
          <p className="v2s-chart-labels" aria-hidden="true"><span>{points[0].label}</span><span>{points[points.length - 1].label}</span></p>
        </figure>
      </div>
      <table className="v2s-table">
        <thead><tr>
          <th>{unit}</th>
          <th>有效投注</th>
          <th>净输赢</th>
        </tr></thead>
        <tbody>
          {recentStatPoints(points).map((p) => (
            <tr key={p.key}><td>{p.label}</td><td>{formatUsd(p.bet)}</td><td>{signedUsd(p.net)}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
