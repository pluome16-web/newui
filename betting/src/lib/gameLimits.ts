import { prisma } from './prisma';
import {
  DEFAULT_MAX_BET_CENTS, DEFAULT_MAX_PAYOUT_CENTS, gameLimitsFromConfig, type GameLimits,
} from './fundsGateValues';

// 自研游戏敞口护栏(每租户可配,存 tenant.config.gameLimits):
//   maxBetCents    单笔最高投注(超则拒注)
//   maxPayoutCents 单笔最高派彩(引擎据 def.maxMultiplier 在下注前拒超限,防 Limbo 等无封顶倍数把庄家押爆)
// 语义:显式 0 = 不限;未配置(缺字段/非法)= 平台安全默认(可被租户覆盖)。金额一律 BigInt 分。
//
// 取值(`pick`)与默认值 2026-09-19 搬进纯层 `fundsGateValues.ts`(战役「风控与审计整改」T13a):
// 「放松判定」要按有效值比,得拿到同一份取值口径。这里原样 re-export,既有引用点不用动。
export { DEFAULT_MAX_BET_CENTS, DEFAULT_MAX_PAYOUT_CENTS };
export type { GameLimits };

// 敞口护栏是慢变的后台设置,却落在**每注热路径**上(Dice 连点等高频投注)。做进程内短 TTL 缓存:
// 命中期内免去每注一次 tenant 查询;配置在后台变更时由 invalidateGameLimits 立即失效(见 tenant PUT),
// 兜底 TTL 保证即使漏调失效也最多滞后 CACHE_TTL_MS 生效(风控级容忍)。
const CACHE_TTL_MS = 5_000;
const cache = new Map<string, { at: number; limits: GameLimits }>();

// 后台改了 tenant.config.gameLimits 后调用,让该租户下一注立即读到新值(不必等 TTL)。
export function invalidateGameLimits(tenantId: string): void {
  cache.delete(tenantId);
}

/** 纯判定:这一注是否超过单笔上限。上限为 0 表示租户显式选择「不限」。
 *
 *  **三个下注入口必须共用这一个判定**(自研引擎 / cryptogame 钱包 / PP 钱包)——
 *  2026-07-27 查出:这道护栏此前只接在自研引擎上,三方游戏的下注回调完全不校验,
 *  玩家在三方厅里想下多大下多大,只受余额限制。而游戏方明确「pilot 不强制限额、
 *  由平台侧风控处理」,球在我们这边,漏一个入口就等于这个租户的敞口护栏不存在。 */
export function overBetLimit(amountCents: bigint, maxBetCents: bigint): boolean {
  if (maxBetCents === 0n) return false;
  return amountCents > maxBetCents;
}

export async function loadGameLimits(tenantId: string): Promise<GameLimits> {
  const now = Date.now();
  const hit = cache.get(tenantId);
  if (hit && now - hit.at < CACHE_TTL_MS) return hit.limits;

  const t = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { config: true } });
  const limits: GameLimits = gameLimitsFromConfig(t?.config);
  cache.set(tenantId, { at: now, limits });
  return limits;
}
