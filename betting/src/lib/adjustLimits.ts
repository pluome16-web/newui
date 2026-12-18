import { prisma } from './prisma';
import {
  DEFAULT_MAX_ADJUST_PER_TX_CENTS, adjustLimitsFromConfig, type AdjustLimits,
} from './fundsGateValues';

// 后台「调整用户余额」的单笔上限(每租户可配,存 tenant.config.adjustLimits):
//   maxPerTxCents 单笔绝对值上限(加钱与扣钱同一把尺子)
//
// **这是本机制的主护栏,不是累计预算。** 理由:scope 档预算的既有语义是
// 「没有配置行 = 无限额」(见 rewardBudget.ts checkBudget 的注释),运营不去配就等于没有护栏 ——
// 正是本项目定义的「假配置面」。单笔上限有平台默认兜底,天然不会漏。
//
// 语义与 gameLimits 保持一致(同一套心智,别发明第二种):
//   显式 0 = 不限;未配置(缺字段/非法/负数)= 平台默认。金额一律 BigInt 分。
//
// 取值(`pick`)与默认值 2026-09-19 搬进纯层 `fundsGateValues.ts`(战役「风控与审计整改」T13a):
// 「放松判定」要按有效值比,得拿到同一份取值口径。这里原样 re-export,既有引用点不用动。
export { DEFAULT_MAX_ADJUST_PER_TX_CENTS };
export type { AdjustLimits };

// 调额是低频人工动作(不像下注在热路径上),本可以不缓存;仍加一层短 TTL 是为了与
// gameLimits 形态一致 —— 两个护栏一个有缓存一个没有,下一个人会怀疑是不是漏了。
const CACHE_TTL_MS = 5_000;
const cache = new Map<string, { at: number; limits: AdjustLimits }>();

/** 后台改了 tenant.config.adjustLimits 后调用,让下一次调额立即读到新值。 */
export function invalidateAdjustLimits(tenantId: string): void {
  cache.delete(tenantId);
}

export async function loadAdjustLimits(tenantId: string): Promise<AdjustLimits> {
  const now = Date.now();
  const hit = cache.get(tenantId);
  if (hit && now - hit.at < CACHE_TTL_MS) return hit.limits;

  const t = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { config: true } });
  const limits: AdjustLimits = adjustLimitsFromConfig(t?.config);
  cache.set(tenantId, { at: now, limits });
  return limits;
}

/** 纯判定:这笔调额是否超限。**按绝对值判** —— 多打一个 0 在扣钱方向同样是事故。
 *  上限为 0 表示租户显式选择「不限」。 */
export function overAdjustLimit(amountCents: bigint, maxPerTxCents: bigint): boolean {
  if (maxPerTxCents === 0n) return false;
  const abs = amountCents < 0n ? -amountCents : amountCents;
  return abs > maxPerTxCents;
}

/** 需要二次确认(输入用户名)的门槛 = 单笔上限的一半。
 *  **派生而非再加一个配置项** —— 多一个要人配的旋钮,就多一处没人配的假配置面。
 *  上限为「不限」时,用平台默认的一半兜底,否则大额确认会整个失效。 */
export function needsNameConfirm(amountCents: bigint, maxPerTxCents: bigint): boolean {
  const base = maxPerTxCents === 0n ? DEFAULT_MAX_ADJUST_PER_TX_CENTS : maxPerTxCents;
  const abs = amountCents < 0n ? -amountCents : amountCents;
  return abs * 2n >= base;
}
