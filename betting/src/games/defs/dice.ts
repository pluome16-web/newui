import { z } from 'zod';
import { diceRoll } from '@/lib/provablyFair';
import { winChance, multiplierFor, validateParams, type Direction } from '../dice';
import type { GameDef } from '../types';

export const diceDef: GameDef = {
  code: 'dice',
  name: '骰子',
  emoji: '🎲',
  description: '自定义胜率与赔率',
  edgeBps: 100, // 1% 内建边际(原全局默认;返水率上限参照)
  validate(p) {
    return validateParams({ target: Number(p.target), direction: p.direction as Direction });
  },
  maxMultiplier(p) {
    return multiplierFor(Number(p.target), p.direction as Direction, this.edgeBps);
  },
  resultSchema: z.object({
    roll: z.number(),          // 本局点数
    target: z.number(),        // 玩家设的目标
    direction: z.enum(['over', 'under']),
    winChance: z.number(),     // 该配置下的中奖概率(展示与校验用)
    payoutMultiplier: z.number(), // 命中时的赔率(**不等于 outcome.multiplier**:输了那个是 0)
  }).strict(),
  play({ serverSeed, clientSeed, nonce, params, houseEdgeBps }) {
    const target = Number(params.target);
    const direction = params.direction as Direction;
    const roll = diceRoll(serverSeed, clientSeed, nonce);
    const win = direction === 'over' ? roll > target : roll < target;
    const mult = multiplierFor(target, direction, houseEdgeBps);
    return {
      win,
      multiplier: win ? mult : 0,
      result: { roll, target, direction, winChance: winChance(target, direction), payoutMultiplier: mult },
    };
  },
};
