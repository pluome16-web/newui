import { z } from 'zod';
import type { GameDef } from './types';
import { diceDef } from './defs/dice';
import { limboDef } from './defs/limbo';
import { coinflipDef } from './defs/coinflip';
import { plinkoDef } from './defs/plinko';

export const GAMES: GameDef[] = [diceDef, limboDef, coinflipDef, plinkoDef];

const BY_CODE = new Map(GAMES.map((g) => [g.code, g]));

export function getGameDef(code: string): GameDef | undefined {
  return BY_CODE.get(code);
}

// Lightweight metadata for lobby/UI (no play functions).
export const GAME_META = GAMES.map((g) => ({
  code: g.code,
  name: g.name,
  emoji: g.emoji,
  description: g.description,
}));

// ── 结果字段字典(地基批 2:兑现 ADR-18「不许裸 JSON」)──────────────────────
//
// **两个形状,别混**:
//   `resultSchema`       = `play()` 的产出(各 def 声明)
//   `storedResultSchema` = 落库 / 进 `bet.settled` 事件的形状
//
// 差别来自 `engine.ts` 落库前的那次 merge:`{ ...outcome.result, win, multiplier }`。
// 不区分的话,拿 `resultSchema` 去校验落库对象会因为多出 win/multiplier 而 strict 报错,
// 而消费方(将来的 `event.result.*` 条件、AI 特征)看到的**恰恰是落库形状**。
// 这一点是写设计文档时对着 engine.ts:136/:163 才看出来的,不是想当然。
const STORED_EXTRA = {
  win: z.boolean(),
  multiplier: z.number(), // plinko 的 result 里也有同名字段,extend 覆盖同值,不冲突
};

/** `play()` 产出形状。未知游戏 → undefined(调用方必须显式处理,不许当成"没有约束")。 */
export function resultSchemaFor(code: string): z.AnyZodObject | undefined {
  return getGameDef(code)?.resultSchema;
}

/** **落库 / 事件**形状 = 产出形状 + win + multiplier,仍然 strict。 */
export function storedResultSchemaFor(code: string): z.AnyZodObject | undefined {
  const base = getGameDef(code)?.resultSchema;
  return base ? base.extend(STORED_EXTRA).strict() : undefined;
}
