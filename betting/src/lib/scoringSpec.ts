// 客户评级的**评分口径**(PRD docs/prd/2026-09-14-advanced-scoring.md §3.1/§3.2)。
// 无 IO、无 server-only —— 这一层决定等级,必须有行为断言
// (.claude/rules/change-discipline.md ②ᶜ:决定结果的纯函数不许长在带 server-only 的文件里,
//  那等于零单测且不报错)。
//
// ⚠️ **分数一律 ×100 的整数**(39.99 分 → 3999)。两个理由:
//   ① 全库只有汇率用 Float,金额与分数一样禁浮点;
//   ② 来源规格要求「按未四舍五入原值判定等级」—— 整数存法天然满足,
//      而浮点会让 39.995 在不同机器上落进不同的档。

/** 七个评分项。 */
export type ScoreKey = 'e' | 'd7' | 'd30' | 'b' | 'a' | 'r' | 't';

export const SCORE_KEYS: readonly ScoreKey[] = ['e', 'd7', 'd30', 'b', 'a', 'r', 't'] as const;

/** 玩家看不到这些名字,它们只出现在后台。 */
export const SCORE_LABEL: Record<ScoreKey, string> = {
  e: '贡献', d7: '周充值', d30: '月充值', b: '余额留存', a: '活动参与', r: '跨周留存', t: '关系时长',
};

/** 权重(百分比整数)。合计必须为 100,由 `weightsValid` 判。 */
export type ScoringWeights = Record<ScoreKey, number>;

/** 来源规格 §4.1 的初始权重。运营可在后台改,改完先预演。 */
export const DEFAULT_WEIGHTS: ScoringWeights = { e: 30, d7: 10, d30: 10, b: 5, a: 5, r: 25, t: 15 };

export function weightsValid(w: ScoringWeights): boolean {
  return SCORE_KEYS.every((k) => Number.isInteger(w[k]) && w[k] >= 0) &&
    SCORE_KEYS.reduce((s, k) => s + w[k], 0) === 100;
}

/** 分项分。×100 整数(0..10000);**null = 这一项没有数据**,不是 0 分。 */
export type Components = Record<ScoreKey, number | null>;

/** 与 prisma 的 `CustomerTier` 枚举同名。这里用字面量联合而不是 import 枚举, */
/** 因为 `@prisma/client` 是运行时模块,引进来会把它带进客户端包。 */
export type Tier = 'OBSERVING' | 'L1' | 'L2' | 'L3' | 'L4';

export type Sufficiency = 'FULL' | 'PARTIAL' | 'INSUFFICIENT';

/** 显示名。**L4 不叫「VIP 候选」** —— 本评级与 VIP 零关系(PO 2026-09-14 定), */
/** 名字里带 VIP 会让运营以为审核过了就升 VIP,而根本不会。 */
export const TIER_LABEL: Record<Tier, string> = {
  OBSERVING: '待观察', L1: 'L1 标准客户', L2: 'L2 稳定客户', L3: 'L3 重点客户', L4: 'L4 核心客户',
};

/**
 * 窄列里用的短名(用户列表那一列)。
 * 全名「L1 标准客户」在标签列里放不下,而只显示「L1」运营看不出是什么档 ——
 * 两个字的后缀是这一列能放下的最大信息量,完整含义走 Tooltip。
 */
export const TIER_SHORT: Record<Tier, string> = {
  OBSERVING: '待观察', L1: 'L1 标准', L2: 'L2 稳定', L3: 'L3 重点', L4: 'L4 核心',
};

/** 五档在界面上的颜色:同一个紫的深浅阶,与配置页那条人群带同源。 */
export const TIER_COLOR: Record<Tier, string> = {
  OBSERVING: '#9ba3b5', L1: '#c6c0f8', L2: '#a297f3', L3: '#7d6dec', L4: '#5741dd',
};

/** 每档的服务安排。运营在页面上直接看到这句,不用去翻文档。 */
export const TIER_SERVICE: Record<Tier, string> = {
  OBSERVING: '首次真钱游戏不足 30 天,或关键数据不足。基础服务。',
  L1: '标准客服。普通客户。',
  L2: '优先客服队列。初级稳定客户,待培养。',
  L3: '高级客服专线。定期服务与优惠互动,建立防流失机制。',
  L4: '专属服务、特殊定制、各类优惠资格。',
};

/** 档位线(×100)。左闭右开:L1 [0,4000) L2 [4000,6000) L3 [6000,8000) L4 [8000,10000]。 */
export type TierCuts = { l2: number; l3: number; l4: number };

export const DEFAULT_CUTS: TierCuts = { l2: 4000, l3: 6000, l4: 8000 };

export function cutsValid(c: TierCuts): boolean {
  return [c.l2, c.l3, c.l4].every((v) => Number.isInteger(v) && v > 0 && v <= 10000) &&
    c.l2 < c.l3 && c.l3 < c.l4;
}

/** 关系时长满多少天才脱离「待观察」(来源规格 §4.3)。 */
export const OBSERVING_DAYS = 30;

/** 建参考分布至少要几个样本;不够就全租户停「待观察」+ 页面提示影子运行。 */
export const MIN_REFERENCE_SAMPLE = 30;

/** 某一项没数据时暂取的中性分(×100)。**不是 0** —— 缺失不许被解释成实际表现。 */
export const NEUTRAL = 5000;

// ── 跨周留存 R(来源规格 §3.6)────────────────────────────────────────────────
// 模式按 W0、W1、W2 顺序记,'1' = 该窗口内有过有效真钱下注。
// **每周一次即可满足窗口条件** —— 多玩、多下注不会额外加分。

/**
 * 活跃模式串,三位,顺序是 W0、W1、W2。
 *
 * **刻意用字面量联合而不是 `string`**:非法模式在编译期就过不去,
 * 运行时不必再检查一遍。收窄成 `string` 的话,拼错的模式会拿到 `undefined`,
 * 而 `undefined` 参与加权算出来的是 NaN —— 那比抛错更难查。
 */
export type ActivePattern = '000' | '001' | '010' | '011' | '100' | '101' | '110' | '111';

const RETENTION: Record<ActivePattern, number> = {
  '000': 0,
  '001': 3300, '010': 3300, '100': 3300, // 仅一个窗口活跃
  '011': 5000, '101': 5000, // 两个窗口但不含 W0,或不连续
  '110': 6700, // 最近连续两周
  '111': 10000, // 最近连续三周
};

/** 活跃模式 → 留存分(×100)。八种模式全部有值,查表不会落空。 */
export function retentionScore(pattern: ActivePattern): number {
  return RETENTION[pattern];
}

/** 从三个窗口的「有没有下注」拼出模式串。顺序是 W0、W1、W2。 */
export function patternOf(w0: boolean, w1: boolean, w2: boolean): ActivePattern {
  return `${w0 ? 1 : 0}${w1 ? 1 : 0}${w2 ? 1 : 0}` as ActivePattern;
}

/** 连续活跃窗口数(从 W0 往前数)。'110' → 2,'011' → 0。 */
export function consecutiveWeeks(pattern: ActivePattern): number {
  let n = 0;
  for (const c of pattern) { if (c === '1') n++; else break; }
  return n;
}

// ── 关系时长 T(来源规格 §3.7)───────────────────────────────────────────────

/** T = min(天数 / 90, 1) × 100。90 天封顶。 */
export function tenureScore(relationshipDays: number): number {
  if (!(relationshipDays > 0)) return 0;
  if (relationshipDays >= 90) return 10000;
  return Math.round((relationshipDays * 10000) / 90);
}

// ── 余额留存 B(来源规格 §3.4)───────────────────────────────────────────────

/**
 * B = min(期末真钱余额 ÷ (期初 + 月充值 + 期间正向非充值真钱入账), 1) × 100。
 *
 * **分母为 0 返回 null,不是 0 也不是 100%** —— 那表示「这个人这段时间没有任何资金基数」,
 * 与「他把钱全花光了」是两回事(来源规格 §9.4 点名要能区分)。
 */
export function balanceRetentionScore(endBalance: bigint, denominator: bigint): number | null {
  if (denominator <= 0n) return null;
  if (endBalance <= 0n) return 0;
  if (endBalance >= denominator) return 10000; // 封顶 1
  return Number((endBalance * 10000n) / denominator);
}

// ── 百分位标准化(来源规格 §4.2)──────────────────────────────────────────────

/**
 * 金额 → 0..10000 分,按参考分布的经验百分位。
 *
 * `cutpoints` 是 101 个升序切点(p0..p100),最小单位整数。
 * - 金额 ≤ 0 得 0 分(规格明写);
 * - 超出参考最大值得满分;
 * - **并列值取中位排名**(规格明写):一批样本挤在同一个值上时,
 *   取它们占据的那段百分位的中点,而不是最低或最高那一端。
 *
 * 全程 BigInt,最后一次除法才落到小整数 —— 金额不许经过浮点。
 */
export function percentileScore(value: bigint, cutpoints: readonly bigint[]): number {
  if (value <= 0n) return 0;
  const n = cutpoints.length;
  if (n < 2) return 0;
  if (value >= cutpoints[n - 1]) return 10000;
  if (value < cutpoints[0]) return 0;

  // 最后一个 <= value 的切点
  let i = 0;
  for (let k = 0; k < n; k++) { if (cutpoints[k] <= value) i = k; else break; }

  const step = 10000 / (n - 1); // 101 个切点 → 每格 100

  if (cutpoints[i] === value) {
    // 并列:往前找同值的起点,取中位
    let a = i;
    while (a > 0 && cutpoints[a - 1] === value) a--;
    return Math.round(((a + i) / 2) * step);
  }

  // 落在 cutpoints[i] 与 cutpoints[i+1] 之间,线性插值
  const lo = cutpoints[i], hi = cutpoints[i + 1];
  const extra = hi > lo ? Number(((value - lo) * BigInt(Math.round(step))) / (hi - lo)) : 0;
  return Math.min(10000, Math.round(i * step) + extra);
}

/** 参考分布的切点个数:p0..p100。 */
export const CUTPOINT_COUNT = 101;

/**
 * 从样本值算 101 个百分位切点(升序)。
 *
 * ⚠️ **只拿正值建分布**。规格里 `金额 ≤ 0 直接得 0 分`,那些人本就不参与排名;
 * 把他们算进分布的话,在一个多数人没贡献的租户里 p0..p60 会全是 0,
 * 于是**随便充一点钱的玩家就被排到 60 分以上** —— 分数看着都很高,而档位失去区分力。
 * 判据一句话:分布回答的是「在**有贡献的人**里他排第几」。
 *
 * 样本不足(少于 `MIN_REFERENCE_SAMPLE`)时返回空数组,调用方据此进入影子运行。
 */
export function cutpointsOf(values: readonly bigint[]): bigint[] {
  const positive = values.filter((v) => v > 0n).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (positive.length < MIN_REFERENCE_SAMPLE) return [];
  const last = positive.length - 1;
  const out: bigint[] = [];
  for (let i = 0; i < CUTPOINT_COUNT; i++) {
    out.push(positive[Math.round((i * last) / (CUTPOINT_COUNT - 1))]);
  }
  return out;
}

// ── 总分与档位 ──────────────────────────────────────────────────────────────

/** 关键项:这几项缺了就**不出分**(保留上一版并标待复核)。B 与 A 不在此列。 */
export const CRITICAL_KEYS: readonly ScoreKey[] = ['e', 'd7', 'd30', 'r', 't'] as const;

export type ScoreResult = {
  /** ×100 整数;`null` 表示这一轮不生成新分数。 */
  total: number | null;
  sufficiency: Sufficiency;
  /** 哪几项没数据(给界面说人话)。 */
  missing: ScoreKey[];
};

/**
 * 七项加权求和。
 *
 * - 关键项缺失 → `INSUFFICIENT`,**不出分**(调用方保留上一版);
 * - 只有 B / A 缺失 → 取中性 50 分参与加权,标 `PARTIAL`;
 *   ⚠️ 中性分**不表示实际表现**,只是让这一项在排序上不起作用。
 */
export function scoreOf(c: Components, w: ScoringWeights): ScoreResult {
  const missing = SCORE_KEYS.filter((k) => c[k] === null);
  const criticalMissing = missing.filter((k) => CRITICAL_KEYS.includes(k));
  if (criticalMissing.length > 0) return { total: null, sufficiency: 'INSUFFICIENT', missing };

  let acc = 0;
  for (const k of SCORE_KEYS) acc += (c[k] ?? NEUTRAL) * w[k];
  // acc 的单位是 (分×100)×(权重%),除以 100 回到 ×100 分
  const total = Math.round(acc / 100);

  return { total, sufficiency: missing.length > 0 ? 'PARTIAL' : 'FULL', missing };
}

/** 分数 → 档位。**左闭右开**,3999 是 L1、4000 是 L2。 */
export function tierOfScore(total: number, cuts: TierCuts = DEFAULT_CUTS): Tier {
  if (total >= cuts.l4) return 'L4';
  if (total >= cuts.l3) return 'L3';
  if (total >= cuts.l2) return 'L2';
  return 'L1';
}

/**
 * 一个玩家的七项**原始值**(取数层的产出)。
 *
 * 这个类型刻意定义在纯层:取数层 `scoringMetrics.ts` 带 `server-only`,
 * 而把它的类型放在那边的话,下面那个纯函数就得 import 一个 server-only 模块 ——
 * 客户端边界守卫会红,而那道守卫是一次生产停机换来的。
 */
export interface MetricInputs {
  /** 30 天 GGR 贡献 − 30 天营销成本。可为负。 */
  contribCents: bigint;
  deposit7Cents: bigint;
  deposit30Cents: bigint;
  /** 期末真钱余额(含待结算提现)。 */
  balanceEndCents: bigint;
  /** 期初余额 + 月充值 + 期间正向非充值入账。≤0 时 B 取 null。 */
  balanceBaseCents: bigint;
  pattern: ActivePattern;
  /** 首次真钱下注至今天数;从未真钱下注为 null。 */
  relationshipDays: number | null;
}

/** 三项走百分位的切点。 */
export type DistCutpoints = { e: readonly bigint[]; d7: readonly bigint[]; d30: readonly bigint[] };

/**
 * 原始值 → 七项分项分。
 *
 * **A 恒为 null**:算它需要「推给玩家几个活动」的曝光数据,平台还没埋这个点。
 * 按规格 §4.2,null 项取中性 50 分参与加权 —— 于是**全体同分,对排名毫无影响**。
 * 这是刻意的,不是漏了;界面上必须明说,否则运营会去调它的权重而调了没有任何效果
 * (本项目管这叫「假配置面」,踩过坑)。
 */
export function componentsOf(m: MetricInputs, cuts: DistCutpoints): Components {
  return {
    e: percentileScore(m.contribCents, cuts.e),
    d7: percentileScore(m.deposit7Cents, cuts.d7),
    d30: percentileScore(m.deposit30Cents, cuts.d30),
    b: balanceRetentionScore(m.balanceEndCents, m.balanceBaseCents),
    a: null,
    r: retentionScore(m.pattern),
    // 从未真钱下注 → 没有关系时长可言(不是 0 天)。classify 会据此落「待观察」。
    t: m.relationshipDays === null ? null : tenureScore(m.relationshipDays),
  };
}

export type ClassifyInput = {
  components: Components;
  weights: ScoringWeights;
  cuts: TierCuts;
  /** 首次真钱下注至今的天数;从未真钱下注传 null。 */
  relationshipDays: number | null;
  /** 参考分布样本量。不足 `MIN_REFERENCE_SAMPLE` 时整租户停「待观察」(影子运行)。 */
  referenceSample: number;
};

export type Classification = ScoreResult & { tier: Tier };

/**
 * 算分 + 定档,一个出口。
 *
 * 「待观察」有三个来源,**判定顺序承重**:
 *   ① 参考分布样本不足 → 整租户影子运行(分数不可信,不该据它给服务);
 *   ② 首次真钱游戏不足 30 天 → 规格明写;
 *   ③ 关键数据缺失 → 不出分。
 * 顺序反了的话,样本不足时会给出一批看起来正常的档位,而它们全建立在一份没意义的分布上。
 */
export function classify(inp: ClassifyInput): Classification {
  if (inp.referenceSample < MIN_REFERENCE_SAMPLE) {
    return { total: null, sufficiency: 'INSUFFICIENT', missing: [], tier: 'OBSERVING' };
  }
  if (inp.relationshipDays === null || inp.relationshipDays < OBSERVING_DAYS) {
    const r = scoreOf(inp.components, inp.weights);
    return { ...r, tier: 'OBSERVING' };
  }
  const r = scoreOf(inp.components, inp.weights);
  if (r.total === null) return { ...r, tier: 'OBSERVING' };
  return { ...r, tier: tierOfScore(r.total, inp.cuts) };
}

// ── 每项的实际影响力(给配置页那条进度条)────────────────────────────────────

/**
 * 「这一项在当前人群里**实际拉开了多少差距**」,归一化到 0..100。
 *
 * 算法 = 该项得分的标准差 × 权重,再按最大的那项归一化。
 * 直觉:一项权重再高,如果所有人得分都一样,它对排名就毫无贡献。
 *
 * **这条是给运营看的诊断,不是给玩家算钱的** —— 所以这里用浮点算标准差是可以的
 * (金额禁浮点那条铁律管的是钱;这个数只决定一条进度条画多宽)。
 *
 * 附带一个设计内的效果:**「活动参与」当前全员为 null,标准差为 0,影响力就是 0**,
 * 于是那条进度条是空的。这比在旁边写十句说明有用 —— 运营一眼看出调它没用。
 */
export function influenceOf(
  rows: readonly Components[],
  w: ScoringWeights,
): Record<ScoreKey, number> {
  const raw = {} as Record<ScoreKey, number>;
  for (const k of SCORE_KEYS) {
    const vals = rows.map((r) => r[k]).filter((v): v is number => v !== null);
    if (vals.length < 2) { raw[k] = 0; continue; }
    const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
    const variance = vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length;
    raw[k] = Math.sqrt(variance) * w[k];
  }
  const max = Math.max(...SCORE_KEYS.map((k) => raw[k]));
  const out = {} as Record<ScoreKey, number>;
  for (const k of SCORE_KEYS) out[k] = max > 0 ? Math.round((raw[k] / max) * 100) : 0;
  return out;
}

// ── 月度评审:候选 → 生效 ────────────────────────────────────────────────────

/** 档位高低,用于判「升」还是「降」。 */
const RANK: Record<Tier, number> = { OBSERVING: -1, L1: 0, L2: 1, L3: 2, L4: 3 };

/** 降级要连续几次评审都够不着。 */
export const DOWNGRADE_STREAK_NEEDED = 2;

export type ReviewState = { effective: Tier; downgradeStreak: number };

export type ReviewOutcome = ReviewState & { changed: boolean };

/**
 * 一次月度评审的结果。
 *
 * - **升级即时生效**(只有降级要连续两次);
 * - 降级第一次只累计,第二次才真降 —— 防的是等级来回跳,客服上午按 L3 给了专线、
 *   下午系统说他 L2,这种事解释不了;
 * - 一旦某次评审不再够不着,streak **清零**(「连续」的含义)。
 *
 * ⚠️ 本函数是纯的,**幂等由调用方用 `lastReviewedPeriod` 保证**
 * (同一个月跑第二次必须短路,否则 streak 加两次,一次评审就把人降了 —— PRD §3.5②)。
 */
export function reviewTier(prev: ReviewState, candidate: Tier): ReviewOutcome {
  const cur = RANK[prev.effective], next = RANK[candidate];

  if (next > cur) return { effective: candidate, downgradeStreak: 0, changed: true };
  if (next === cur) return { effective: prev.effective, downgradeStreak: 0, changed: false };

  const streak = prev.downgradeStreak + 1;
  if (streak >= DOWNGRADE_STREAK_NEEDED) {
    return { effective: candidate, downgradeStreak: 0, changed: true };
  }
  return { effective: prev.effective, downgradeStreak: streak, changed: false };
}

/** L4 要人工审核过才落生效档;没审过的停在 L3(而不是直接给 L4)。 */
export function effectiveWithL4Gate(reviewed: Tier, l4Approved: boolean): Tier {
  if (reviewed === 'L4' && !l4Approved) return 'L3';
  return reviewed;
}
