import { z } from 'zod';

// 营销小游戏 · 猜单双(丁半)—— 纯层(无 IO、无 node:crypto)。
// 两颗六面骰,押「双(丁,偶数)」或「单(半,奇数)」,按两点之和的奇偶判;
// 中了按赔率(含本金)派彩。赔率与筹码档进版本表,改它 = 新增一个版本。

export const CHOHAN_CODE = 'chohan';

export type ChohanSide = 'even' | 'odd';

export interface ChohanPaytable {
  version: number;
  /** 赔率(含本金)的百分数:195 = 1.95 倍。 */
  oddsPct: bigint;
  /** 服务端只收这几档筹码(分)。 */
  stakesCents: readonly bigint[];
}

const V1: ChohanPaytable = {
  version: 1,
  oddsPct: 195n,
  stakesCents: [100n, 500n, 1000n, 2000n, 5000n],
};

const PAYTABLES: Readonly<Record<number, ChohanPaytable>> = { 1: V1 };

export const CHOHAN_PAYTABLE_VERSION = 1;

export function chohanPaytable(version: number = CHOHAN_PAYTABLE_VERSION): ChohanPaytable {
  const pt = PAYTABLES[version];
  if (!pt) throw new Error(`未知的猜单双奖金表版本:${version}`);
  return pt;
}

export const chohanParamsSchema = z.object({ side: z.enum(['even', 'odd']) }).strict();
export type ChohanParams = z.infer<typeof chohanParamsSchema>;

export const chohanStoredParamsSchema = chohanParamsSchema.extend({ paytableVersion: z.number().int() }).strict();

export const chohanResultSchema = z.object({
  dice: z.tuple([z.number().int().min(1).max(6), z.number().int().min(1).max(6)]),
  sum: z.number().int().min(2).max(12),
  parity: z.enum(['even', 'odd']),
  win: z.boolean(),
}).strict();
export type ChohanResult = z.infer<typeof chohanResultSchema>;

export function isChohanStake(stakeCents: bigint, version: number = CHOHAN_PAYTABLE_VERSION): boolean {
  return chohanPaytable(version).stakesCents.includes(stakeCents);
}

export function chohanMaxPayoutCents(stakeCents: bigint, version: number = CHOHAN_PAYTABLE_VERSION): bigint {
  return (stakeCents * chohanPaytable(version).oddsPct) / 100n;
}

/** 一个 [0,1) 随机数 → 骰点 1..6。 */
export function dieOf(f: number): number {
  return Math.floor(f * 6) + 1;
}

/** 出结果:`floats` 至少两个(调用方用 `floatsFromHmac` 取)。纯函数,可逐局复算。 */
export function rollChohan(floats: readonly number[], p: ChohanParams, stakeCents: bigint, version: number = CHOHAN_PAYTABLE_VERSION): { result: ChohanResult; payoutCents: bigint } {
  if (floats.length < 2) throw new Error('猜单双需要两个随机数');
  const dice: [number, number] = [dieOf(floats[0]), dieOf(floats[1])];
  const sum = dice[0] + dice[1];
  const parity: ChohanSide = sum % 2 === 0 ? 'even' : 'odd';
  const win = parity === p.side;
  return { result: { dice, sum, parity, win }, payoutCents: win ? chohanMaxPayoutCents(stakeCents, version) : 0n };
}

/** 理论返还率(万分比):两颗骰子之和为偶 / 奇的概率都是 18/36,所以 = 0.5 × 赔率。 */
export function chohanRtpBps(version: number = CHOHAN_PAYTABLE_VERSION): number {
  return Number(chohanPaytable(version).oddsPct * 50n);
}
