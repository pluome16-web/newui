import { z } from 'zod';
import { floatFromHmac } from '@/lib/provablyFair';
import type { GameDef } from '../types';

// Coinflip: pick heads/tails, ~2x on win (minus house edge).
export const coinflipDef: GameDef = {
  code: 'coinflip',
  name: '掷币',
  emoji: '🪙',
  description: '正反两面,接近翻倍',
  edgeBps: 100, // 1% 内建边际(原全局默认;返水率上限参照)
  validate(p) {
    if (p.side !== 'heads' && p.side !== 'tails') return '请选择正面或反面';
    return null;
  },
  maxMultiplier() {
    return Math.floor(2 * (1 - this.edgeBps / 10000) * 10000) / 10000; // 固定 ~2×(扣边际)
  },
  resultSchema: z.object({
    landed: z.enum(['heads', 'tails']), // 开出的那一面
    side: z.enum(['heads', 'tails']),   // 玩家押的那一面
    payoutMultiplier: z.number(),
  }).strict(),
  play({ serverSeed, clientSeed, nonce, params, houseEdgeBps }) {
    const side = params.side as 'heads' | 'tails';
    const f = floatFromHmac(serverSeed, clientSeed, nonce);
    const landed = f < 0.5 ? 'heads' : 'tails';
    const win = landed === side;
    const mult = Math.floor(2 * (1 - houseEdgeBps / 10000) * 10000) / 10000;
    return { win, multiplier: win ? mult : 0, result: { landed, side, payoutMultiplier: mult } };
  },
};
