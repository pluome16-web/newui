import { fromMinorUnits, toMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import type { PrizeRank } from './audio';

// 转盘展示层的小工具。金额一律「元字符串 ↔ 分(bigint)」往返,**不经浮点**;
// 奖额、扣款、派彩全部取自服务端,这里只做换算与排版,不产生任何结果。

export const SECTORS = 10;
export const SECTOR_DEG = 360 / SECTORS;

export const cents = (v: string): bigint => toMinorUnits(v, ACCOUNT_CURRENCY);
export const yuan = (c: bigint): string => fromMinorUnits(c, ACCOUNT_CURRENCY);

/** 奖品稀有度分级(按扇区下标:越靠后越大越稀有),决定文字发光、灯光与音效规格。 */
export function prizeRank(sector: number): PrizeRank {
  if (sector >= 8) return 'grand';
  if (sector >= 6) return 'big';
  if (sector >= 4) return 'mid';
  return 'small';
}

/** num/den 的百分比,保留 digits 位小数(整数运算,向下取整)。 */
export function ratioPct(num: bigint, den: bigint, digits: number): string {
  if (den <= 0n) return '—';
  const scale = 10n ** BigInt(digits);
  const v = (num * 100n * scale) / den;
  const int = v / scale;
  const frac = (v % scale).toString().padStart(digits, '0');
  return digits > 0 ? `${int}.${frac}%` : `${int}%`;
}

/** 万分比 → 百分比字符串(两位小数)。 */
export const bpsPct = (bps: number): string => ratioPct(BigInt(bps), 10000n, 2);

/** 奖额相对单价的倍率,两位小数。 */
export function multiplier(prize: bigint, cost: bigint): string {
  if (cost <= 0n) return '—';
  const v = (prize * 100n) / cost;
  return `${v / 100n}.${(v % 100n).toString().padStart(2, '0')}x`;
}

/** 可复现的伪随机(mulberry32):只给动画的散布与落点抖动用,与开奖结果无关。 */
export function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 派彩金额的「量级」:整数部分的位数(按分算,不经浮点)。1 元级 = 1,1000 元级 = 4。 */
function magnitude(payoutCents: bigint): number {
  if (payoutCents <= 0n) return 0;
  return Math.max(0, payoutCents.toString().length - 2);
}

/** 金额 → 飞行片数:小奖 5 片起步,大奖最多 26 片;窄屏封顶 14 片(每片一个合成层,低端机会掉帧)。 */
export function pieceCountFor(payoutCents: bigint): number {
  if (payoutCents <= 0n) return 0;
  const cap = typeof window !== 'undefined' && window.innerWidth <= 480 ? 14 : 26;
  return Math.max(5, Math.min(cap, Math.round(4 + (magnitude(payoutCents) + 0.5) * 7)));
}

/** 金额 → 力度 0~1,控制扩散半径、尺寸与音量。 */
export function strengthFor(payoutCents: bigint): number {
  if (payoutCents <= 0n) return 0;
  return Math.min(1, (magnitude(payoutCents) + 0.5) / 4);
}

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
