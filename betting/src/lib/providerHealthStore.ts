import 'server-only';
import { prisma } from './prisma';
import { healthStateKey, parseHealthState, EMPTY_HEALTH, type HealthState } from './providerProbeSpec';

/**
 * 拨测状态的**唯一存取点**(`SystemState[<provider>:health]`),两家拨测与服务状况页共用。
 * 各写一遍的形态是:一家写的形状另一家读不出来,页面显示「从未拨测」而任务表显示「不可用」。
 */
export async function readProviderHealth(provider: string): Promise<{ state: HealthState; updatedAt: Date } | null> {
  const row = await prisma.systemState.findUnique({ where: { key: healthStateKey(provider) } });
  if (!row) return null;
  const state = parseHealthState(row.value);
  return state ? { state, updatedAt: row.updatedAt } : null;
}

/** 读回状态;没有行 / 读不出来 → 空状态(从零计连败)。给拨测任务用。 */
export async function readProviderHealthOrEmpty(provider: string): Promise<HealthState> {
  return (await readProviderHealth(provider))?.state ?? EMPTY_HEALTH;
}

export async function writeProviderHealth(provider: string, s: HealthState): Promise<void> {
  const key = healthStateKey(provider);
  const value = JSON.stringify(s);
  await prisma.systemState.upsert({ where: { key }, update: { value }, create: { key, value } });
}
