import { z } from 'zod';
import { floatFromHmac } from '@/lib/provablyFair';
import type { GameDef } from '../types';

// Limbo: player picks a target multiplier; a random crash multiplier is drawn
// from a Pareto-like distribution. Win if crash >= target. Pays the target.
export const limboDef: GameDef = {
  code: 'limbo',
  name: 'Limbo',
  emoji: '🚀',
  description: '押注目标倍数,博取爆点',
  edgeBps: 100, // 1% 内建边际(原全局默认;返水率上限参照)
  validate(p) {
    const t = Number(p.target);
    if (Number.isNaN(t)) return '目标倍数无效';
    if (t < 1.01 || t > 1000000) return '目标倍数范围 1.01 ~ 1000000';
    return null;
  },
  maxMultiplier(p) {
    return Math.floor(Number(p.target) * 10000) / 10000; // 中奖即按玩家选的目标倍数派彩
  },
  resultSchema: z.object({
    crash: z.number(),  // 本局爆点
    target: z.number(), // 玩家押的目标倍数
  }).strict(),
  play({ serverSeed, clientSeed, nonce, params, houseEdgeBps }) {
    const target = Number(params.target);
    const f = floatFromHmac(serverSeed, clientSeed, nonce);
    const edge = 1 - houseEdgeBps / 10000;
    // crash point: P(crash >= x) ≈ edge / x  -> fair-ish with house edge
    const raw = 1 / (1 - Math.min(f, 0.99999999));
    const crash = Math.max(1, Math.min(1_000_000, Math.floor(raw * edge * 100) / 100));
    const win = crash >= target;
    return {
      win,
      multiplier: win ? Math.floor(target * 10000) / 10000 : 0,
      result: { crash, target },
    };
  },
};
