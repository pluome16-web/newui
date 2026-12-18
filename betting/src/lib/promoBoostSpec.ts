// 返水 / 返佣**加成额度**的判定口径(PRD `2026-09-12-promo-rebate-referral-boost`,批 4b)。
//
// **纯层:无 IO、无 prisma、无 server-only** —— 所以每条判定都能喂真实值跑单测,
// 而不是只能起实例间接验(纪律 ②ˣ)。查库与扣减归 `promoBoost.ts`。
//
// ── 这一层回答三件事 ────────────────────────────────────────────────────────
//   ① 此刻这个玩家的加成是多少(`mergeBoost`)—— 多条活动怎么合并
//   ② 这一笔该额外给多少(`boostPayout`)—— 额度不够时只给到用完为止
//   ③ 玩家/运营看到的那句话(`boostPlayerLine` / `boostOperatorLine`)
//
// ── 为什么是额度不是时段(PO 2026-09-12 拍板)────────────────────────────────
// PO 原话:「到了 1000,他自己核销了,就没有了」。结束条件是**额度用完**,不是时间到。
// 时段制只要比一下时间;额度制要记「已经用掉多少」、要逐笔扣、还要处理最后一笔只够一部分。

/** 加成作用在哪一样。**取值集合的唯一事实源** —— schema 里那一列是 String。 */
export const BOOST_KINDS = ['rebate', 'referral'] as const;
export type BoostKind = (typeof BOOST_KINDS)[number];

/** 加成行的状态。四档**不能合并成一个布尔** —— 用完的、过期的、被撤的,事后追责是三件事。 */
export const BOOST_STATUSES = ['OPEN', 'USED', 'EXPIRED', 'REVOKED'] as const;
export type BoostStatus = (typeof BOOST_STATUSES)[number];

/** 兜底止期的默认天数(PO 定)。额度制没有自然终点,不设兜底的形态是
 *  「玩家半年后回来还带着一笔谁也想不起来的加成」。 */
export const DEFAULT_BOOST_DAYS = 90;

/** 一条加成在判定时需要的全部事实。**收已经查好的值**,自己不查库。 */
export interface BoostFacts {
  kind: BoostKind;
  status: BoostStatus;
  boostBps: number;
  quotaCents: bigint;
  usedCents: bigint;
  expiresAt: Date;
  ruleName: string;
}

/** 这条加成此刻还生效吗。**按现值现算**,不依赖清理任务跑没跑 ——
 *  依赖任务的话,任务停一天就是所有人多拿一天加成,而没人看得出来。 */
export function boostLive(b: BoostFacts, now: Date): boolean {
  if (b.status !== 'OPEN') return false;
  if (b.expiresAt <= now) return false;       // 兜底止期到,没用完也作废
  if (remainingCents(b) <= 0n) return false;  // 额度用完 = 核销
  return b.boostBps > 0;
}

/** 还剩多少额度。**永不为负** —— 负数会让「还剩 $-3」出现在玩家页上。 */
export function remainingCents(b: Pick<BoostFacts, 'quotaCents' | 'usedCents'>): bigint {
  const left = b.quotaCents - b.usedCents;
  return left > 0n ? left : 0n;
}

/**
 * 多条加成怎么合并成一个数。**取最高,不叠加**(PO 2026-09-12 拍板)。
 *
 * 叠加会让两条 +50% 变成 +100%,而运营配第二条时想的通常是「再给一档」,不是「翻倍」。
 * 返回的是**那一条**,不只是 bps —— 扣额度时要扣在具体某一条上,只回数字的话调用方还得自己找。
 *
 * ⚠️ 只看**生效中**的:过期的、用完的、被撤的都不参与,否则一条早就核销的加成
 * 会把当前费率抬上去,而它在界面上已经显示成「已结束」。
 */
export function mergeBoost(
  all: readonly BoostFacts[],
  kind: BoostKind,
  now: Date,
): BoostFacts | null {
  let best: BoostFacts | null = null;
  for (const b of all) {
    if (b.kind !== kind) continue;
    if (!boostLive(b, now)) continue;
    if (!best || b.boostBps > best.boostBps) best = b;
  }
  return best;
}

/**
 * 加成后的费率(万分比)。`boostBps` 是**在原费率之上额外加的比例**,不是绝对值:
 * 原 50bps、加成 2500bps(+25%)→ 62bps。
 *
 * **向下取整**:与 `computeRebate` 同一条口径,金额一律不进位。
 */
export function boostedRateBps(baseBps: number, boostBps: number): number {
  if (baseBps <= 0 || boostBps <= 0) return Math.max(0, baseBps);
  return baseBps + Math.floor((baseBps * boostBps) / 10000);
}

export interface BoostPayout {
  /** 这一笔额外给多少(已按剩余额度夹过)。 */
  extraCents: bigint;
  /** 给完之后额度是不是用光了 —— 用光就要落核销终态。 */
  exhausted: boolean;
}

/**
 * 这一笔额外该给多少。
 *
 * ⚠️ **额度不够时只给到用完为止,不给整笔**(PRD §3.4)。
 * 额度剩 $3、这一笔算出来 $10 → 只给 $3,然后核销。
 * 不这么做的形态是「说好封顶 1000,实际发出 1007」—— 运营的封顶被击穿,
 * 而账目全对、没有任何报错。
 */
export function boostPayout(b: BoostFacts, wantExtraCents: bigint): BoostPayout {
  const left = remainingCents(b);
  if (left <= 0n || wantExtraCents <= 0n) return { extraCents: 0n, exhausted: left <= 0n };
  const give = wantExtraCents < left ? wantExtraCents : left;
  return { extraCents: give, exhausted: give >= left };
}

/** 原费率那笔 vs 加成后那笔,差额就是「额外多给的」。调用方拿它去 `boostPayout` 夹额度。 */
export function extraFromRates(turnoverCents: bigint, baseBps: number, boostedBps: number): bigint {
  if (turnoverCents <= 0n) return 0n;
  const base = (turnoverCents * BigInt(Math.max(0, baseBps))) / 10000n;
  const full = (turnoverCents * BigInt(Math.max(0, boostedBps))) / 10000n;
  return full > base ? full - base : 0n;
}

/** 分 → `$1,234.50`。本层自己给,保持零依赖(与 `promoWithdrawalSpec` 同一处理)。 */
function usd(cents: bigint): string {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const whole = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}$${whole}.${(abs % 100n).toString().padStart(2, '0')}`;
}

/**
 * 玩家在返水中心看到的那一行。
 *
 * ⚠️ **必须写「还剩多少」,不能只写「加成中」**:额度制下玩家最想知道的是
 * 「我还能多拿多少」,而那个数每天都在变。只说「加成中」的话,他既不知道什么时候结束、
 * 也不知道还剩多少 —— 等它某天悄悄没了,他会以为平台偷偷调低了比例。
 */
export function boostPlayerLine(b: BoostFacts, now: Date): string | null {
  if (!boostLive(b, now)) return null;
  const pct = (b.boostBps / 100).toFixed(b.boostBps % 100 === 0 ? 0 : 2);
  return `活动「${b.ruleName}」加成中:比平时多 ${pct}%,还剩 ${usd(remainingCents(b))} 额度。`
    + '额度用完就结束,不影响你平时的比例。';
}

/** 运营在用户 360 看到的那一行:比例 / 额度 / 已用 / 剩余,四个数一次说清。 */
export function boostOperatorLine(b: BoostFacts): string {
  const pct = (b.boostBps / 100).toFixed(b.boostBps % 100 === 0 ? 0 : 2);
  const label = b.kind === 'rebate' ? '返水' : '返佣';
  return `${label}加成 +${pct}% · 额度 ${usd(b.quotaCents)} · 已用 ${usd(b.usedCents)}`
    + ` · 剩余 ${usd(remainingCents(b))}`;
}
