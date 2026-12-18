// 猜单双:素材地址、动画时长与展示口径。
// 赔率 / 筹码 / 返还率一律来自服务端 `config`,这里不抄任何一个数。

import { toMinorUnits, fromMinorUnits, formatUsd, ACCOUNT_CURRENCY } from '@/lib/money';
import type { ChohanParamsView, ChohanResultView, RoundView } from '@/components/minigames/api';

const BASE = '/minigames-assets/chohan';

export const ASSET = {
  wings: `${BASE}/ch-wings.webp`,
  chip: `${BASE}/ch-chip-20.webp`,
  corner: `${BASE}/ch-corner.webp`,
  volumeOn: `${BASE}/ch-icon-volume-on.webp`,
  volumeOff: `${BASE}/ch-icon-volume-off.webp`,
  howto: `${BASE}/ch-icon-howto.webp`,
  gift: `${BASE}/ch-icon-gift.webp`,
  sparkles: `${BASE}/ch-icon-sparkles.webp`,
  cash: `${BASE}/ch-cash.webp`,
  ingot: `${BASE}/ch-ingot.webp`,
  gun: `${BASE}/ch-gun.webp`,
  sfxCash: `${BASE}/ch-cash-22k.wav`,
  sfxCoin: `${BASE}/ch-coin.wav`,
} as const;

/** 派彩飞行与大奖金币雨的掉落物:钞票捆、金锭、手枪 */
export const FLIGHT_SKINS: readonly string[] = [ASSET.cash, ASSET.ingot, ASSET.gun];

export const HISTORY_SLOTS = 5;

/** 盖盅 / 摇晃 / 揭开 的时长 */
export const COVER_MS = 520;
export const SHAKE_MS = 2400;
export const LIFT_MS = 720;

export type Side = 'even' | 'odd';

export interface SideMeta { id: Side; zh: string; hint: string; examples: string }

export const SIDE_META: Record<Side, SideMeta> = {
  even: { id: 'even', zh: '双', hint: '偶数', examples: '2 4 6 8 10 12' },
  odd: { id: 'odd', zh: '单', hint: '奇数', examples: '3 5 7 9 11' },
};

/** 底栏按钮的左右顺序:单在前、双在后 */
export const BET_ORDER: readonly SideMeta[] = [SIDE_META.odd, SIDE_META.even];

/** 两骰之和各点数的组合数(36 种等可能) */
const SUM_WAYS: Record<number, number> = { 2: 1, 3: 2, 4: 3, 5: 4, 6: 5, 7: 6, 8: 5, 9: 4, 10: 3, 11: 2, 12: 1 };

export function waysOf(side: Side): number {
  return Object.entries(SUM_WAYS)
    .filter(([sum]) => (Number(sum) % 2 === 0) === (side === 'even'))
    .reduce((a, [, w]) => a + w, 0);
}

/** 万分比 → 「97.50%」。整数算,不经浮点。 */
export function fmtBps(bps: number): string {
  const n = Math.max(0, Math.round(bps));
  return `${Math.floor(n / 100)}.${String(n % 100).padStart(2, '0')}%`;
}

/** 组合数 / 36 → 百分比(四舍五入到万分位) */
export function fmtWays(ways: number): string {
  return fmtBps(Math.round((ways * 10000) / 36));
}

export const cents = (v: string): bigint => toMinorUnits(v, ACCOUNT_CURRENCY);
export const yuan = (c: bigint): string => fromMinorUnits(c, ACCOUNT_CURRENCY);

/** 筹码面上只印面额(整数面额去掉「.00」);完整金额走 `formatUsd` 进读屏文字。 */
export function chipFace(stake: string): string {
  return stake.endsWith('.00') ? stake.slice(0, -3) : stake;
}

export function maxStake(stakes: readonly string[]): string | null {
  let best: string | null = null;
  for (const s of stakes) if (best === null || cents(s) > cents(best)) best = s;
  return best;
}

export type ChohanRound = RoundView<ChohanParamsView, ChohanResultView>;

export function resultLabel(parity: Side, win: boolean, payout: string): string {
  const zh = SIDE_META[parity].zh;
  return win ? `开${zh} · 猜中 ${formatUsd(payout)}` : `开${zh} · 未中`;
}

export function shortHash(h: string): string {
  return h.length > 20 ? `${h.slice(0, 10)}…${h.slice(-6)}` : h;
}

export function reducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}
