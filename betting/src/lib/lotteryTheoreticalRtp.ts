// 六合彩 · 理论派彩率(含本金)的精确计算。纯模块:无 IO、无 prisma、无 server-only。
//
// 用途:核一份赔率表(默认模板 / 租户配置 / 本期快照)在「号码完全随机」时庄家每收 100 期望赔出多少。
// ≥ 100% = 庄家长期稳亏。结果**不是抽样**,是在完整样本空间上精确计数:
//   样本空间 = 6 个有序正码 + 1 个特码,两两不同 → P(49,7) 种等可能结果。
// 只看特码的玩法直接逐个特码调 `judgeBet`(判定口径与结算同一份,不另写);
// 看正码 / 看组合的玩法按排列数公式计数,`test/lotteryTheoreticalRtp.test.ts` 用 `judgeBet` 抽样交叉核对。
//
// 派彩率 = (赔率 × 中奖结果数 + 1 × 和局结果数) ÷ 总结果数(和局退本金,算作赔出 1 倍)。
// 计数全程 BigInt;输出 `rtpBps` 为万分比向下取整(16118 = 161.18%)。

import {
  judgeBet, PLAYS, ZODIAC_RING, numbersOfZodiac, lianComboOdds, combinations,
  NUMBER_OPTIONS, type Mappings,
} from './lotteryRules';

const N = 49;

/** 排列数 P(n,k) = n·(n−1)·…·(n−k+1)。 */
export function perm(n: number, k: number): bigint {
  if (k < 0 || k > n) return 0n;
  let r = 1n;
  for (let i = 0; i < k; i++) r *= BigInt(n - i);
  return r;
}

/** 完整样本空间:6 个有序正码 + 1 个特码。 */
export const TOTAL_OUTCOMES = perm(N, 7);

export interface RtpCount {
  winWays: bigint;
  drawnWays: bigint;
}

/** 派彩率万分比(向下取整)。 */
export function rtpBps(oddsMilli: number, c: RtpCount, total: bigint = TOTAL_OUTCOMES): number {
  const num = BigInt(oddsMilli) * c.winWays + 1000n * c.drawnWays;
  return Number((num * 10000n) / (1000n * total));
}

/**
 * 给定中奖结果数,要达到目标派彩率该配多少赔率(毫值,向下取整到 10 毫 = 0.01 倍)。
 * 只用于「给运营 / PO 的建议值」,不参与结算。和局玩法不适用(本函数不计和局)。
 */
export function oddsForTargetRtp(winWays: bigint, targetBps: number, total: bigint = TOTAL_OUTCOMES): number {
  if (winWays <= 0n) return 0;
  const milli = (BigInt(targetBps) * 1000n * total) / (10000n * winWays);
  return Number((milli / 10n) * 10n);
}

// ── 只看特码的玩法:逐个特码调 judgeBet ──────────────────────────────────
/** 某一注在「特码 = 1..49」上的中奖 / 和局个数(乘上其余 6 个正码的排列数 P(48,6) 即结果数)。 */
export function specialOnlyCount(play: string, option: string, m: Mappings): RtpCount {
  let win = 0n; let drawn = 0n;
  for (let sp = 1; sp <= N; sp++) {
    const r = judgeBet({ play, option, oddsMilli: 1 }, { normals: [], special: sp }, m).outcome;
    if (r === 'WON') win++;
    else if (r === 'DRAWN') drawn++;
  }
  const rest = perm(N - 1, 6);
  return { winWays: win * rest, drawnWays: drawn * rest };
}

// ── 看正码的玩法 ───────────────────────────────────────────────────────
/** 特码可在正码之外的 43 个号里任取。 */
const SPECIAL_FREE = BigInt(N - 6);

/** 正码:指定号码出现在 6 个正码里。 */
export const zhengmaCount = (): RtpCount => ({ winWays: 6n * perm(N - 1, 5) * SPECIAL_FREE, drawnWays: 0n });
/** 正码特:第 i 位正码 = 指定号码(位置固定,其余 5 位任取)。 */
export const zhengmateCount = (): RtpCount => ({ winWays: perm(N - 1, 5) * SPECIAL_FREE, drawnWays: 0n });

/** 指定的 k 个号码全部在正码里(不限位置)。 */
const allInNormals = (k: number): bigint => perm(6, k) * perm(N - k, 6 - k) * SPECIAL_FREE;

export const lianmaCounts = {
  /** 二全中:两号都是正码。 */
  '2ALL': (): RtpCount => ({ winWays: allInNormals(2), drawnWays: 0n }),
  /** 三全中:三号都是正码。 */
  '3ALL': (): RtpCount => ({ winWays: allInNormals(3), drawnWays: 0n }),
  /** 三中二 · 恰中两个正码(第三个不在正码里;特码不限)。 */
  '3OF2_2': (): RtpCount => ({ winWays: 3n * perm(6, 2) * perm(N - 3, 4) * SPECIAL_FREE, drawnWays: 0n }),
  /** 三中二 · 三个全中。 */
  '3OF2_3': (): RtpCount => ({ winWays: allInNormals(3), drawnWays: 0n }),
  /** 特串:一个是特码、另一个在正码里(两种分工)。 */
  TE2: (): RtpCount => ({ winWays: 2n * 6n * perm(N - 2, 5), drawnWays: 0n }),
};

// ── 组合覆盖类(连肖 / 连尾):成员各自的号码组都至少开出一个(7 个号里)─────
/** 若干互不相交的号码组,每组至少有一个号出现在 7 个开奖号里的结果数(容斥)。 */
export function allGroupsHitCount(groupSizes: number[]): bigint {
  let sum = 0n;
  const k = groupSizes.length;
  for (let mask = 0; mask < 1 << k; mask++) {
    let excluded = 0; let bits = 0;
    for (let i = 0; i < k; i++) if (mask & (1 << i)) { excluded += groupSizes[i]; bits++; }
    const avoid = perm(N - excluded, 7);
    sum += bits % 2 === 0 ? avoid : -avoid;
  }
  return sum;
}

const tailSize = (d: number): number => {
  let c = 0;
  for (let n = 1; n <= N; n++) if (n % 10 === d) c++;
  return c;
};

// ── 汇总:一份玩法赔率表 → 每个投注项的理论派彩率 ────────────────────────
export interface RtpItem {
  play: string;
  option: string;
  oddsMilli: number;
  rtpBps: number;
}

type PlaysOdds = Record<string, { odds: Record<string, number> } | undefined>;

/**
 * 逐投注项算理论派彩率。`plays` 与 `LotteryConfig.plays` / `LotteryDraw.plays` 同形;
 * `m` 是那一期(或那一年)的生肖年 + 五行表 —— **五行派彩率随年表变**,必须传对应年份的表。
 * 连肖 / 连尾按「全部组合」逐个算(组合赔率 = 成员最低赔率,与下单快照同一函数)。
 * 未配赔率(≤0)的项跳过。
 */
export function theoreticalRtp(plays: PlaysOdds, m: Mappings): RtpItem[] {
  const out: RtpItem[] = [];
  const push = (play: string, option: string, oddsMilli: number, c: RtpCount) => {
    if (!(oddsMilli > 0)) return;
    out.push({ play, option, oddsMilli, rtpBps: rtpBps(oddsMilli, c) });
  };
  for (const def of PLAYS) {
    const odds = plays[def.code]?.odds;
    if (!odds) continue;
    switch (def.code) {
      case 'tema':
      case 'liangmian': case 'texiao': case 'touwei': case 'wuxing': case 'sebo': case 'banbo': {
        const options = def.code === 'tema' ? NUMBER_OPTIONS : def.options ?? [];
        for (const o of options) push(def.code, o, odds[o], specialOnlyCount(def.code, o, m));
        break;
      }
      case 'zhengma':
        for (const o of NUMBER_OPTIONS) push('zhengma', o, odds[o], zhengmaCount());
        break;
      case 'zhengmate':
        for (let p = 1; p <= 6; p++) for (const n of NUMBER_OPTIONS) push('zhengmate', `P${p}:${n}`, odds[`P${p}:${n}`], zhengmateCount());
        break;
      case 'lianma':
        for (const k of ['2ALL', '3ALL', 'TE2'] as const) push('lianma', k, odds[k], lianmaCounts[k]());
        // 三中二一注两档:派彩率 = 中二档 + 中三档之和
        if (odds['3OF2_2'] > 0 && odds['3OF2_3'] > 0) {
          const bps = rtpBps(odds['3OF2_2'], lianmaCounts['3OF2_2']()) + rtpBps(odds['3OF2_3'], lianmaCounts['3OF2_3']());
          out.push({ play: 'lianma', option: '3OF2', oddsMilli: odds['3OF2_2'], rtpBps: bps });
        }
        break;
      case 'lianxiao':
        for (let n = 1; n <= 5; n++) for (const c of combinations([...ZODIAC_RING], n)) {
          const sizes = c.map((z) => numbersOfZodiac(z, m.zodiacYear).length);
          push('lianxiao', `LX${n}:${c.join('+')}`, lianComboOdds(odds, 'LX', n, c), { winWays: allGroupsHitCount(sizes), drawnWays: 0n });
        }
        break;
      case 'lianwei': {
        const digits = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
        for (let n = 1; n <= 5; n++) for (const c of combinations(digits, n)) {
          push('lianwei', `LW${n}:${c.join('+')}`, lianComboOdds(odds, 'LW', n, c.map(String)), {
            winWays: allGroupsHitCount(c.map(tailSize)), drawnWays: 0n,
          });
        }
        break;
      }
    }
  }
  return out;
}

/** 按「玩法 + 档位」汇总最低 / 最高派彩率(连肖 / 连尾按 LX1..LX5 / LW1..LW5 分档,连码按子玩法)。 */
export function summarizeRtp(items: RtpItem[]): { group: string; count: number; minBps: number; maxBps: number; overPar: number }[] {
  const g = new Map<string, { count: number; minBps: number; maxBps: number; overPar: number }>();
  for (const it of items) {
    const tier = it.play === 'lianxiao' || it.play === 'lianwei' ? it.option.split(':')[0]
      : it.play === 'lianma' ? `lianma:${it.option}` : it.play;
    const cur = g.get(tier) ?? { count: 0, minBps: Infinity, maxBps: -Infinity, overPar: 0 };
    cur.count++;
    cur.minBps = Math.min(cur.minBps, it.rtpBps);
    cur.maxBps = Math.max(cur.maxBps, it.rtpBps);
    if (it.rtpBps >= 10000) cur.overPar++;
    g.set(tier, cur);
  }
  return [...g.entries()].map(([group, v]) => ({ group, ...v }));
}
