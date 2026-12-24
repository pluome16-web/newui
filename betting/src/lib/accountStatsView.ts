// 玩家「我的数据」怎么显示的**唯一口径**(纯模块,无 IO、无 server-only,单测在 `test/accountStatsView.test.ts`)。
// 旧页账户总览 `(member)/account/StatsCard.tsx` 与新版 `/v2/report` 共用:三段时间、带符号的金额写法、
// 走势图的几何。数字本身全部是 `/api/account/stats` 的原值,这里不重算。2026-12-24 从旧页原样搬来,行为不变。

import { formatUsd } from './money';

export const STATS_TABS = [
  { key: '7d', label: '近 7 天' },
  { key: '30d', label: '近 30 天' },
  { key: 'all', label: '累计' },
] as const;

export type StatsTabKey = (typeof STATS_TABS)[number]['key'];

export interface AccountStatPoint {
  key: string;
  label: string;
  bet: string;
  net: string;
  netPositive: boolean;
}

/** `GET /api/account/stats` 的返回。金额是美元小数串。 */
export interface AccountStats {
  period: StatsTabKey;
  granularity: 'day' | 'month';
  bet: string;
  net: string;
  netPositive: boolean;
  deposit: string;
  series: AccountStatPoint[];
}

function isZero(value: string): boolean {
  return /^-?0(?:\.0+)?$/.test(value);
}

/** 盈亏写法:正 `+$…`、负 `−$…`、零不带符号。 */
export function signedUsd(value: string): string {
  const negative = value.startsWith('-');
  const prefix = isZero(value) ? '' : negative ? '−' : '+';
  return `${prefix}${formatUsd(negative ? value.slice(1) : value)}`;
}

/** 明细表给最近几个点,新的在上。 */
export const recentStatPoints = (points: AccountStatPoint[]) => points.slice(-6).reverse();

/** 两张走势图的几何(SVG 视口坐标)。`Number` 只用来定像素位置,不参与任何金额。 */
export function statsChartGeometry(points: AccountStatPoint[]) {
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
  const betY = (index: number) => lineHeight - ((betValues[index] ?? 0) / maxBet) * (lineHeight - 8);
  const linePoints = points.map((_, i) => `${xAt(i).toFixed(1)},${betY(i).toFixed(1)}`).join(' ');
  const areaPath = points.length
    ? `M${xAt(0).toFixed(1)},${lineHeight} L${linePoints.split(' ').join(' L')} L${xAt(points.length - 1).toFixed(1)},${lineHeight} Z`
    : '';
  const bars = points.map((point, index) => {
    const height = Math.max(1.5, (Math.abs(netValues[index]) / maxNet) * (zero - 6));
    const positive = netValues[index] >= 0;
    return { key: point.key, x: xAt(index) - barWidth / 2, y: positive ? zero - height : zero, width: barWidth, height, positive };
  });
  return { width, lineHeight, barHeight, zero, xAt, betY, linePoints, areaPath, bars };
}

/** 指针落在第几个点上。`ratio` = 指针在图里的横向位置(0–1)。 */
export function statIndexAt(ratio: number, count: number): number {
  return Math.max(0, Math.min(count - 1, Math.floor(ratio * count)));
}
