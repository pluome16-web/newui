// Shared contract for all self-built (provably-fair) games.
import type { z } from 'zod';

export interface PlayContext {
  serverSeed: string;
  clientSeed: string;
  nonce: number;
  params: Record<string, unknown>;
  houseEdgeBps: number;
}

export interface GameOutcome {
  win: boolean;
  multiplier: number; // payout multiplier (0 when lost); up to 4 dp
  // Game-specific data persisted on the round and shown in the UI / verifier.
  // 形状由各 def 的 `resultSchema` 声明并在引擎落库前**强制校验**(地基批 2);
  // 这里保持宽松类型是因为 `play()` 的返回是逐游戏的,共用接口无法静态描述。
  result: Record<string, unknown>;
}

export interface GameDef {
  code: string;
  name: string;
  emoji: string;
  description: string;
  // Per-game house edge (bps). Replaces the former global tenant.config.houseEdgeBps
  // (VIP 重构 P2 边际下沉): 内建在赔率里,也是返水率上限校验的参照。engine 从此取,
  // 注入 PlayContext.houseEdgeBps。
  edgeBps: number;
  validate(params: Record<string, unknown>): string | null;
  play(ctx: PlayContext): GameOutcome;
  // 本次下注(给定合法 params)可能的**最大派彩倍数**——引擎据此在下注前拒绝超「单笔最高派彩」上限的注(敞口护栏)。
  maxMultiplier(params: Record<string, unknown>): number;
  /**
   * 本游戏 `play()` 产出的 `result` 形状(地基批 2,兑现 ADR-18「不许裸 JSON」)。
   *
   * **必填,不是可选** —— 加一个游戏而不定字典,typecheck 当场红,而不是等到某天
   * 有人想按局面做营销/风控/AI 特征时才发现「结果是一坨谁也说不清的 JSON」。
   * 一律 `.strict()`:多塞一个没声明的字段就是漂移,应当在写入点被拒。
   *
   * 注意这是 **play() 的产出形状**,不是落库形状 —— 引擎落库前会 merge 进
   * `win`/`multiplier`(见 `registry.storedResultSchemaFor`),消费方一律对落库形状编程。
   */
  resultSchema: z.AnyZodObject;
}
