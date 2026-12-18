/**
 * 六合彩期次数据报表的**计算口径**(纯函数,无 IO、无 server-only —— 单测直接喂数据跑)。
 * PRD `docs/prd/2026-09-17-lottery-draw-report.md`。
 *
 * 四件事,各自只有一份:
 *   ① 理论派彩(期望)与方差 —— 特码族 / 正码族,组合族不算(§3.3);
 *   ② 两个判定分开:赔率判定(确定性)与偏离判定(统计性,坎泰利界)—— **不许合成一个**;
 *   ③ 包号判定(§3.4);
 *   ④ 归属日区间(开奖日期,香港日历日)。
 *
 * 金额一律 BigInt 分。期望与方差是有理数,统一放大到公分母 D = 49² × 48 存成整数,
 * 跨玩法、跨期次直接相加(期望可加;各期独立,方差可加)。
 */
import { judgeBet, PLAY_BY_CODE, type Mappings, type PlayFamily } from './lotteryRules';
import { familyOf, normalFamily, specialFamily, type ExposureBet } from './lotteryExposureSpec';

/** 公分母:特码族期望分母 49、方差分母 49²;正码族期望分母 49、E[X²] 分母 49×48。 */
export const MOMENT_D = 49n * 49n * 48n;

/** 偏离判定系数的平方:k² = 99 → 坎泰利界保证「纯靠运气越过这条线」的概率 ≤ 1/(1+k²) = 1%(对任意分布成立)。 */
export const DEVIATION_K_SQUARED = 99n;

/** 包号:覆盖 ≥ 40 个不同特码号,且任一号注额 ≤ 本期特码注额的 10%。 */
export const PACKAGE_MIN_NUMBERS = 40;
export const PACKAGE_MAX_SHARE_BPS = 1000;

/** 单期内某玩法(或某族)的一组注单,已按 (玩法, 选项, 赔率) 聚合。 */
export interface StakeGroup { play: string; option: string; oddsMilli: number; amountCents: bigint }

/** 理论矩:期望与方差都乘了 `MOMENT_D`。 */
export interface Moments { expectedD: bigint; varianceD: bigint }
export const ZERO_MOMENTS: Moments = { expectedD: 0n, varianceD: 0n };
export const addMoments = (a: Moments, b: Moments): Moments => ({ expectedD: a.expectedD + b.expectedD, varianceD: a.varianceD + b.varianceD });

const EPOCH = new Date(0);
const asBets = (groups: StakeGroup[]): ExposureBet[] =>
  groups.map((g) => ({ userId: '', play: g.play, option: g.option, oddsMilli: g.oddsMilli, amountCents: g.amountCents, detail: {}, createdAt: EPOCH }));

/** 特码族一个玩法:49 个结果等概率。输入是 49 格赔付(`specialFamily` 恒给 49 格)。 */
export function specialMoments(payouts: bigint[]): Moments {
  let s = 0n; let s2 = 0n;
  for (const p of payouts) { s += p; s2 += p * p; }
  // E = s/49 → E·D = s·49·48;Var = s2/49 − s²/49² → Var·D = (49·s2 − s²)·48
  return { expectedD: s * 49n * 48n, varianceD: (49n * s2 - s * s) * 48n };
}

/**
 * 正码族:`W[i][n-1]` = 正 i+1 位开出 n 要赔多少。正一…正六是 49 选 6 的等概率有序排列:
 *   E = Σ_i (1/49) Σ_n W_i(n)
 *   E[X²] = Σ_i (1/49) Σ_n W_i(n)² + Σ_{i≠j} (S_i·S_j − Σ_n W_i(n)·W_j(n)) / (49·48)
 */
export function normalMoments(W: bigint[][]): Moments {
  const S = W.map((row) => row.reduce((a, v) => a + v, 0n));
  const total = S.reduce((a, v) => a + v, 0n);
  let sq = 0n;
  for (const row of W) for (const v of row) sq += v * v;
  let cross = 0n;
  for (let i = 0; i < W.length; i++) {
    for (let j = 0; j < W.length; j++) {
      if (i === j) continue;
      let dot = 0n;
      for (let n = 0; n < 49; n++) dot += W[i][n] * W[j][n];
      cross += S[i] * S[j] - dot;
    }
  }
  // E[X²]·(49·48) = 48·sq + cross;Var·D = 49·(48·sq + cross) − 48·total²
  return { expectedD: total * 49n * 48n, varianceD: 49n * (48n * sq + cross) - 48n * total * total };
}

export interface DrawPlayTheory {
  play: string;
  family: PlayFamily;
  moments: Moments | null; // 组合族 null(不计算)
}

export interface DrawTheory {
  plays: DrawPlayTheory[];
  /** 特码族全族 49 格赔付(01..49),用于特码名次;族无投注时 null。 */
  specialHeat: bigint[] | null;
}

/** 一期的理论矩(逐玩法)+ 特码族 49 格。输入是这一期全部非撤单作废的注单聚合(含组合族,组合族只标「不计算」)。 */
export function drawTheory(groups: StakeGroup[], m: Mappings): DrawTheory {
  const plays = [...new Set(groups.map((g) => g.play))];
  const out: DrawPlayTheory[] = [];
  let specialHeat: bigint[] | null = null;
  const specialGroups = groups.filter((g) => familyOf(g.play) === 'special');
  if (specialGroups.length) {
    const sf = specialFamily(asBets(specialGroups), m);
    specialHeat = sf.heat.map((h) => h.payoutCents);
    for (const bp of sf.byPlay) out.push({ play: bp.play, family: 'special', moments: specialMoments(bp.heat.map((h) => h.payoutCents)) });
  }
  for (const play of plays) {
    const family = familyOf(play);
    if (family === 'special') continue;
    if (family === 'combo') { out.push({ play, family, moments: null }); continue; }
    const nf = normalFamily(asBets(groups.filter((g) => g.play === play)));
    const W = nf.zhengmate.map((row) => row.map((p, k) => p + nf.zhengma[k]));
    out.push({ play, family, moments: normalMoments(W) });
  }
  return { plays: out, specialHeat };
}

/** 本期特码在 49 格里排第几坏(1 = 赔最多)。并列按号码升序。特码族无投注或特码缺失 → null。 */
export function specialRank(heat: bigint[] | null, special: number | null): number | null {
  if (!heat || special == null || special < 1 || special > 49) return null;
  const order = heat.map((p, i) => ({ n: i + 1, p }))
    .sort((a, b) => (a.p === b.p ? a.n - b.n : a.p > b.p ? -1 : 1));
  return order.findIndex((o) => o.n === special) + 1;
}

// ── 判定 ─────────────────────────────────────────────────────────────────

/** 赔率判定:理论派彩 ≥ 注额 = 按这组赔率庄家理论上不赚钱。 */
export type OddsVerdict = 'losing' | 'ok' | 'na';
/** 偏离判定:实际派彩相对理论值,是否超出运气可解释(坎泰利 1%)。 */
export type DeviationVerdict = 'normal' | 'high' | 'low' | 'na';

export function oddsVerdict(stakeCents: bigint, mo: Moments | null): OddsVerdict {
  if (!mo || stakeCents <= 0n) return 'na';
  return mo.expectedD >= stakeCents * MOMENT_D ? 'losing' : 'ok';
}

export function deviationVerdict(stakeCents: bigint, actualPayoutCents: bigint, mo: Moments | null): DeviationVerdict {
  if (!mo || stakeCents <= 0n) return 'na';
  // (A − E)² > k²·Var,两边乘 D² 保持整数:(A·D − E·D)² > k²·(Var·D)·D
  const diffD = actualPayoutCents * MOMENT_D - mo.expectedD;
  if (diffD === 0n) return 'normal';
  const over = diffD * diffD > DEVIATION_K_SQUARED * mo.varianceD * MOMENT_D;
  if (!over) return 'normal';
  return diffD > 0n ? 'high' : 'low';
}

/** 整数平方根(向下取整)。 */
export function isqrt(v: bigint): bigint {
  if (v < 2n) return v < 0n ? 0n : v; // 方差按定义非负;负数只可能来自上游写错,夹成 0 让范围收窄为一个点
  let x = BigInt(Math.floor(Math.sqrt(Number(v))));
  while (x * x > v) x -= 1n;
  while ((x + 1n) * (x + 1n) <= v) x += 1n;
  return x;
}

export interface RateView {
  theoryBps: number | null;
  lowBps: number | null;
  highBps: number | null;
}

/** 理论派彩率与正常波动范围(万分比)。组合族 / 无注额 → 全 null。 */
export function rateView(stakeCents: bigint, mo: Moments | null): RateView {
  if (!mo || stakeCents <= 0n) return { theoryBps: null, lowBps: null, highBps: null };
  const den = stakeCents * MOMENT_D;
  const kSigmaD = isqrt(DEVIATION_K_SQUARED * mo.varianceD * MOMENT_D); // k·σ·D
  const low = mo.expectedD - kSigmaD;
  return {
    theoryBps: Number((mo.expectedD * 10000n) / den),
    lowBps: low <= 0n ? 0 : Number((low * 10000n) / den),
    highBps: Number(((mo.expectedD + kSigmaD) * 10000n) / den),
  };
}

/** 开奖运气(分,正 = 开奖对庄家有利)= 期望派彩 − 实际派彩。期望按公分母向下取整到分。 */
export function drawLuckCents(expectedD: bigint, actualPayoutCents: bigint): bigint {
  return expectedD / MOMENT_D - actualPayoutCents;
}

// ── 包号 ─────────────────────────────────────────────────────────────────

export interface PackageStat { covered: number; stakeCents: bigint; maxOptionCents: bigint }

export function isPackage(s: PackageStat): boolean {
  return s.covered >= PACKAGE_MIN_NUMBERS
    && s.stakeCents > 0n
    && s.maxOptionCents * 10000n <= s.stakeCents * BigInt(PACKAGE_MAX_SHARE_BPS);
}

export const shareBps = (part: bigint, whole: bigint) => (whole > 0n ? Number((part * 10000n) / whole) : 0);

/** 从一个玩家本期的特码注单(选项 → 注额)算包号统计。选项认不出号码的不计覆盖。 */
export function packageStatOf(bets: Array<{ option: string; amountCents: bigint }>): PackageStat {
  const by = new Map<number, bigint>();
  let stake = 0n;
  for (const b of bets) {
    const n = parseInt(b.option, 10);
    if (!(n >= 1 && n <= 49)) continue;
    by.set(n, (by.get(n) ?? 0n) + b.amountCents);
    stake += b.amountCents;
  }
  let max = 0n;
  for (const v of by.values()) if (v > max) max = v;
  return { covered: by.size, stakeCents: stake, maxOptionCents: max };
}

// ── 归属日区间 ────────────────────────────────────────────────────────────

export const QUICK_RANGES = ['last30', 'last90', 'thisMonth', 'lastMonth'] as const;
export type QuickRange = (typeof QUICK_RANGES)[number];
export const MAX_RANGE_DAYS = 366;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const toUtc = (day: string) => new Date(`${day}T00:00:00Z`);
const fmt = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (day: string, n: number) => fmt(new Date(toUtc(day).getTime() + n * 86_400_000));

export function isDay(v: unknown): v is string {
  return typeof v === 'string' && DAY_RE.test(v) && fmt(toUtc(v)) === v;
}

/** 快捷区间 → [from, to](含两端,香港日历日)。`today` 由调用方用 `lotteryDayOf(now)` 给。 */
export function quickRange(kind: QuickRange, today: string): { from: string; to: string } {
  const [y, mo] = today.split('-').map(Number);
  switch (kind) {
    case 'last30': return { from: addDays(today, -29), to: today };
    case 'last90': return { from: addDays(today, -89), to: today };
    case 'thisMonth': return { from: `${today.slice(0, 7)}-01`, to: today };
    case 'lastMonth': {
      const first = new Date(Date.UTC(y, mo - 2, 1));
      const last = new Date(Date.UTC(y, mo - 1, 0));
      return { from: fmt(first), to: fmt(last) };
    }
  }
}

/** 自选区间校验:格式、先后、跨度 ≤ 366 天。不合法返回原因(给运营看的话)。 */
export function checkRange(from: string, to: string): string | null {
  if (!isDay(from) || !isDay(to)) return '日期格式不正确';
  if (from > to) return '开始日期不能晚于结束日期';
  const days = (toUtc(to).getTime() - toUtc(from).getTime()) / 86_400_000 + 1;
  if (days > MAX_RANGE_DAYS) return `区间最长 ${MAX_RANGE_DAYS} 天`;
  return null;
}

/** 玩法中文名(认不出返回原码)。 */
export const playLabelOf = (play: string) => PLAY_BY_CODE.get(play)?.label ?? play;

/** 给单测用:按实际开奖结果逐组判一遍,得到「这组注单本期应赔多少」。报表本身读注单上的真实派彩,不调它。 */
export function payoutUnder(groups: StakeGroup[], draw: { normals: number[]; special: number }, m: Mappings): bigint {
  let sum = 0n;
  for (const g of groups) {
    const j = judgeBet({ play: g.play, option: g.option, oddsMilli: g.oddsMilli, detail: {} }, draw, m);
    if (j.outcome === 'WON') sum += (g.amountCents * BigInt(j.oddsMilli)) / 1000n;
    else if (j.outcome === 'DRAWN') sum += g.amountCents;
  }
  return sum;
}
