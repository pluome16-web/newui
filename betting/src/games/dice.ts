import { diceRoll } from '@/lib/provablyFair';

// House edge in basis points (1% = 100 bps). Configurable per tenant.
export const DEFAULT_HOUSE_EDGE_BPS = 100;

export type Direction = 'over' | 'under';

export interface DiceParams {
  target: number; // 0.01 .. 99.98
  direction: Direction;
}

export interface DiceOutcome {
  roll: number;
  win: boolean;
  winChance: number; // percent
  multiplier: number; // payout multiplier applied to the bet
  payoutMinorUnits: bigint; // 0 if lose
}

// Win chance (percent) given target + direction, before house edge.
export function winChance(target: number, direction: Direction): number {
  if (direction === 'over') return Math.max(0, 100 - target);
  return Math.max(0, target);
}

// Fair multiplier = 100 / winChance, reduced by the house edge.
export function multiplierFor(target: number, direction: Direction, houseEdgeBps: number): number {
  const chance = winChance(target, direction);
  if (chance <= 0) return 0;
  const fair = 100 / chance;
  const edge = 1 - houseEdgeBps / 10000;
  return Math.floor(fair * edge * 10000) / 10000; // 4 dp
}

export function validateParams(params: DiceParams): string | null {
  const { target, direction } = params;
  if (direction !== 'over' && direction !== 'under') return '方向无效';
  if (typeof target !== 'number' || Number.isNaN(target)) return '目标值无效';
  // Keep at least ~0.01% win chance on both ends.
  if (direction === 'over' && (target < 0.01 || target > 98)) return '目标值超出范围 (0.01 ~ 98)';
  if (direction === 'under' && (target < 2 || target > 99.99)) return '目标值超出范围 (2 ~ 99.99)';
  return null;
}

export function settleDice(
  betAmount: bigint,
  params: DiceParams,
  serverSeed: string,
  clientSeed: string,
  nonce: number,
  houseEdgeBps: number,
): DiceOutcome {
  const roll = diceRoll(serverSeed, clientSeed, nonce);
  const win =
    params.direction === 'over' ? roll > params.target : roll < params.target;
  const chance = winChance(params.target, params.direction);
  const multiplier = multiplierFor(params.target, params.direction, houseEdgeBps);

  // payout = floor(betAmount * multiplier), computed in integer minor units.
  // multiplier has up to 4 dp, so scale by 10000.
  const scaled = BigInt(Math.round(multiplier * 10000));
  const payout = win ? (betAmount * scaled) / 10000n : 0n;

  return {
    roll,
    win,
    winChance: chance,
    multiplier,
    payoutMinorUnits: payout,
  };
}
