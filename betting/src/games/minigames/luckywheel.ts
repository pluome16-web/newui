import { z } from 'zod';

// 营销小游戏 · 幸运转盘 —— 纯层(无 IO、无 node:crypto,玩家端也能 import 奖金表做展示)。
// 奖金表照原工程 `LuckyWheelPaytable v1` 逐项搬来,金额一律「分」为单位的整数:
// 加总与最高派彩预检全程 BigInt,不经过任何浮点(PRD `2026-09-19-minigames-wheel-chohan` §3.2)。
// **改权重或奖额 = 新增一个版本**,别改已登记的版本 —— 旧局按各自记下的版本复算。

export const LUCKYWHEEL_CODE = 'luckywheel';

export type WheelTierId = 'silver' | 'gold' | 'star';

export interface WheelTier {
  id: WheelTierId;
  name: string;
  /** 一抽的价格(分)。 */
  costCents: bigint;
  /** 10 个扇区的奖额(分),顺序与 `weights` 一一对应。 */
  prizesCents: readonly bigint[];
}

export interface WheelPaytable {
  version: number;
  weights: readonly number[];
  tiers: Readonly<Record<WheelTierId, WheelTier>>;
}

const c = (xs: number[]): bigint[] => xs.map((x) => BigInt(x));

const V1: WheelPaytable = {
  version: 1,
  weights: [3200, 2600, 1900, 1200, 700, 260, 100, 32, 6, 2],
  tiers: {
    silver: { id: 'silver', name: '白银转盘', costCents: 400n, prizesCents: c([118, 188, 288, 588, 888, 1588, 1888, 5888, 8888, 18888]) },
    gold: { id: 'gold', name: '黄金转盘', costCents: 1280n, prizesCents: c([388, 588, 888, 1888, 2888, 4888, 6788, 18888, 28888, 58888]) },
    star: { id: 'star', name: '星耀转盘', costCents: 4000n, prizesCents: c([1188, 1888, 2888, 5588, 8888, 16888, 18888, 58888, 88888, 188888]) },
  },
};

const PAYTABLES: Readonly<Record<number, WheelPaytable>> = { 1: V1 };

export const WHEEL_PAYTABLE_VERSION = 1;
export const WHEEL_TIMES = [1, 10, 50] as const;
export type WheelTimes = (typeof WHEEL_TIMES)[number];
export const WHEEL_TIER_IDS: readonly WheelTierId[] = ['silver', 'gold', 'star'];

export function wheelPaytable(version: number = WHEEL_PAYTABLE_VERSION): WheelPaytable {
  const pt = PAYTABLES[version];
  if (!pt) throw new Error(`未知的转盘奖金表版本:${version}`);
  return pt;
}

export const wheelParamsSchema = z.object({
  tier: z.enum(['silver', 'gold', 'star']),
  times: z.union([z.literal(1), z.literal(10), z.literal(50)]),
}).strict();
export type WheelParams = z.infer<typeof wheelParamsSchema>;

/** 落库的下注内容 = 玩家选的 + 当时的奖金表版本。 */
export const wheelStoredParamsSchema = wheelParamsSchema.extend({ paytableVersion: z.number().int() }).strict();

/** 落库的结果:每一抽落在哪个扇区、奖额多少(分,字符串 —— Json 列放不下 BigInt)。 */
export const wheelResultSchema = z.object({
  draws: z.array(z.object({ sector: z.number().int().min(0), prizeCents: z.string().regex(/^\d+$/) }).strict()),
}).strict();
export type WheelResult = z.infer<typeof wheelResultSchema>;

/** 这一注的总价(分)。 */
export function wheelStakeCents(p: WheelParams, version: number = WHEEL_PAYTABLE_VERSION): bigint {
  return wheelPaytable(version).tiers[p.tier].costCents * BigInt(p.times);
}

/** 这一注最坏情况的派彩(分)= 抽数 × 该档最高奖 —— 最高派彩预检用它,不用倍数乘法。 */
export function wheelMaxPayoutCents(p: WheelParams, version: number = WHEEL_PAYTABLE_VERSION): bigint {
  const prizes = wheelPaytable(version).tiers[p.tier].prizesCents;
  const top = prizes.reduce((m, x) => (x > m ? x : m), 0n);
  return top * BigInt(p.times);
}

/** 一个 [0,1) 随机数 → 扇区下标:`floor(f × 权重和)` 落进累计权重区间。 */
export function sectorOf(f: number, weights: readonly number[]): number {
  const total = weights.reduce((a, b) => a + b, 0);
  const r = Math.floor(f * total);
  let acc = 0;
  for (let i = 0; i < weights.length; i++) {
    acc += weights[i];
    if (r < acc) return i;
  }
  return weights.length - 1;
}

/**
 * 出结果:`floats` 由调用方用 `floatStream(serverSeed, clientSeed, nonce, times)` 取好(长度 = 抽数)。
 * 纯函数,玩家拿揭示的种子能逐抽复算。
 */
export function drawWheel(floats: readonly number[], p: WheelParams, version: number = WHEEL_PAYTABLE_VERSION): { result: WheelResult; payoutCents: bigint } {
  if (floats.length !== p.times) throw new Error(`随机数个数 ${floats.length} 与抽数 ${p.times} 不符`);
  const pt = wheelPaytable(version);
  const prizes = pt.tiers[p.tier].prizesCents;
  let payoutCents = 0n;
  const draws = floats.map((f) => {
    const sector = sectorOf(f, pt.weights);
    payoutCents += prizes[sector];
    return { sector, prizeCents: prizes[sector].toString() };
  });
  return { result: { draws }, payoutCents };
}

/** 理论返还率(万分比,整数):Σ 权重 × 奖额 ÷ (权重和 × 档价)。单测钉住三档 ≈ 90.5%。 */
export function wheelRtpBps(tier: WheelTierId, version: number = WHEEL_PAYTABLE_VERSION): number {
  const pt = wheelPaytable(version);
  const t = pt.tiers[tier];
  const total = BigInt(pt.weights.reduce((a, b) => a + b, 0));
  const ev = pt.weights.reduce((acc, w, i) => acc + BigInt(w) * t.prizesCents[i], 0n);
  return Number((ev * 10000n) / (total * t.costCents));
}
