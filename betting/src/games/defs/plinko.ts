import { z } from 'zod';
import { hmac } from '@/lib/provablyFair';
import type { GameDef } from '../types';
// 赔率表提取到 plinkoTables.ts(客户端安全),引擎与前端画布共用同一事实源。
import { PLINKO_TABLES as TABLES, type PlinkoRisk as Risk } from '../plinkoTables';

// Plinko: a ball falls through `rows` pegs; each peg sends it left/right.
// The landing bucket's table value is the payout multiplier (can be < 1).
export const plinkoDef: GameDef = {
  code: 'plinko',
  name: 'Plinko',
  emoji: '🔻',
  description: '小球穿钉,落点决定倍数',
  edgeBps: 100, // 1% 内建边际(原全局默认;返水率上限参照)
  validate(p) {
    const rows = Number(p.rows);
    if (![8, 12, 16].includes(rows)) return '行数只支持 8 / 12 / 16';
    if (!['low', 'medium', 'high'].includes(p.risk as string)) return '风险等级无效';
    return null;
  },
  maxMultiplier(p) {
    return Math.max(...TABLES[p.risk as Risk][Number(p.rows)]); // 该风险/行数赔率表的最大桶值
  },
  resultSchema: z.object({
    rows: z.number().int(),
    risk: z.enum(['low', 'medium', 'high']),
    bucket: z.number().int(),          // 落槽序号 = 右偏次数
    path: z.array(z.number().int()),   // 逐层左右(0/1),用于前端复盘与可验证性
    multiplier: z.number(),            // 该槽赔率;落库时会被 outcome.multiplier 覆盖(同值)
  }).strict(),
  play({ serverSeed, clientSeed, nonce, params }) {
    const rows = Number(params.rows);
    const risk = params.risk as Risk;
    const digest = hmac(serverSeed, clientSeed, nonce);
    const path: number[] = [];
    let rights = 0;
    for (let i = 0; i < rows; i++) {
      const byte = parseInt(digest.slice(i * 2, i * 2 + 2), 16);
      const right = byte >= 128 ? 1 : 0;
      path.push(right);
      rights += right;
    }
    const table = TABLES[risk][rows];
    const multiplier = table[rights];
    // Always "settles" with a multiplier; engine pays bet * multiplier.
    return { win: multiplier > 0, multiplier, result: { rows, risk, bucket: rights, path, multiplier } };
  },
};
