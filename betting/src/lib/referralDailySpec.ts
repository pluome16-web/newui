import { boostedRateBps } from './promoBoostSpec';

/**
 * 全民推广按天佣金的**判定口径**(纯函数,无 IO)。
 * PRD `docs/prd/2026-09-17-referral-turnover-commission.md` §3.1 / §3.2。
 *
 * IO 那一半(汇总注单、查推荐链、查充值、锁、入账)在 `referralDaily.ts`;
 * 「谁拿第几级、按什么比例、被封顶截掉多少、加成怎么分到每一行」全在这里,喂真实形状就能跑。
 *
 * ── 比例的单位 ──────────────────────────────────────────────────────────────
 * 存的是「每 $10,000 有效投注返多少**分**」(返 $50 = 0.50% 存 5000)。
 * **运营看到和填的是百分比**(两位小数,与返水规则页同一个口径;PO 2026-09-17 定,推翻原 3B「每 $10,000 返 $X」的填法)——
 * 换算只在下面 `pctToPerWan` / `perWanToPct` / `perWanPctLabel` 三个函数里,页面不许自己乘除。
 * 这个数恰好也是「万分之一基点」(5000 = 50bps × 100),所以:
 *   · 佣金 = ⌊有效投注(分) × 比例 / 1,000,000⌋
 *   · 与返水 / 利润空间(bps)比较时 × 100 对齐,全程整数,不走浮点。
 */

/** 比例上限:100%(每 $10,000 返 $10,000)。 */
export const PER_WAN_MAX = 1_000_000;
/** 每 $10,000 返多少「分」 → 佣金的除数。 */
export const PER_WAN_DENOM = 1_000_000n;
/** 最多发几级(PO 2026-09-17:核心固定 1~3 级)。 */
export const MAX_REFERRAL_LEVELS = 3;

/** 金额为 0 的行写哪个原因。有钱的行为 null。 */
export type ZeroReason =
  | 'not_effective'      // 下线累计充值没到门槛 X
  | 'referrer_inactive'  // 推广人不是 ACTIVE(这一级跳过,链继续往上)
  | 'no_rate'            // 这个场馆这一级比例是 0(大类与场馆都没配)
  | 'below_one_cent'     // 有比例,但投注太小,向下取整不足 1 分
  | 'capped';            // 被单人封顶截到 0

export const ZERO_REASON_LABELS: Record<ZeroReason, string> = {
  not_effective: '下线未达有效门槛',
  referrer_inactive: '推荐人账号不可用',
  no_rate: '该场馆未配比例',
  below_one_cent: '投注太小,不足 1 分',
  capped: '已达封顶',
};

export interface ReferralRateConfig {
  /** 发几级,0 = 没配。 */
  levels: number;
  byCategory: Readonly<Record<string, readonly number[]>>;
  byVenue: Readonly<Record<string, readonly number[]>>;
}

/** 一个比例数组是否合法:整数、0~上限。 */
export function isValidPerWan(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= PER_WAN_MAX;
}

/**
 * 场馆 V 第 L 级的比例。场馆有单独的一行就**整行**盖过大类(不是逐级回落):
 * 运营在场馆那行把第 2 级填成 0,意思就是这个场馆第 2 级不给,而不是「回落到大类」。
 */
export function referralRateFor(cfg: ReferralRateConfig, venueKey: string, categoryKey: string, level: number): number {
  if (level < 1 || level > cfg.levels) return 0;
  const row = cfg.byVenue[venueKey] ?? cfg.byCategory[categoryKey];
  const v = row?.[level - 1];
  return isValidPerWan(v) ? v : 0;
}

/** 这个场馆各级比例之和最多是多少(利润空间提示用;不含活动加成)。 */
export function referralRateSumFor(cfg: ReferralRateConfig, venueKey: string, categoryKey: string): number {
  let sum = 0;
  for (let l = 1; l <= cfg.levels; l++) sum += referralRateFor(cfg, venueKey, categoryKey, l);
  return sum;
}

export function commissionOf(turnoverCents: bigint, ratePerWan: number): bigint {
  if (turnoverCents <= 0n || ratePerWan <= 0) return 0n;
  return (turnoverCents * BigInt(ratePerWan)) / PER_WAN_DENOM;
}

/** 活动加成后的比例 —— 与返水、旧返佣同一个公式(按比例放大,单位无关)。 */
export function boostedPerWan(basePerWan: number, boostBps: number): number {
  return boostedRateBps(basePerWan, boostBps);
}

/** 表单百分比(两位小数)→ 存储单位。夹进 [0%, 100%];非数字当 0。与返水页 `pctToBps` 同一个取整。 */
export function pctToPerWan(pct: unknown): number {
  const n = Number(pct);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(10_000, Math.round(n * 100))) * 100;
}

/** 存储单位 → 表单百分比(回显)。 */
export function perWanToPct(ratePerWan: number): number {
  return ratePerWan / 10_000;
}

/**
 * 展示串:百分比,至少两位小数。活动加成后的比例可能更细(0.50% × 125% = 0.625%),
 * 最多显示到四位、**不四舍五入**(存储单位本来就只到 0.0001%)。整数拼串,不走浮点。
 */
export function perWanPctLabel(ratePerWan: number): string {
  const v = Math.max(0, Math.trunc(ratePerWan));
  let frac = String(v % 10_000).padStart(4, '0');
  while (frac.length > 2 && frac.endsWith('0')) frac = frac.slice(0, -1);
  return `${Math.floor(v / 10_000).toLocaleString('en-US')}.${frac}%`;
}

// ── 一天的排布 ──────────────────────────────────────────────────────────────

export interface RefereeDay {
  refereeId: string;
  /** 累计到账充值 ≥ X(按当天结束取数)。 */
  effective: boolean;
  venues: ReadonlyArray<{ venueKey: string; venueName: string; categoryKey: string; turnoverCents: bigint }>;
}

export interface PlannedRow {
  referrerId: string;
  refereeId: string;
  venueKey: string;
  venueName: string;
  categoryKey: string;
  level: number;
  turnoverCents: bigint;
  /** 实际用的比例(含加成);推广人不可用 / 下线无效时记配置原价。 */
  ratePerWan: number;
  /** 未封顶的原价佣金 / 加成价佣金。已判为 0 的行两者都是 0。 */
  base: bigint;
  gross: bigint;
  /** 封顶之前就能确定的 0 原因(`capped` 要到封顶那一步才知道)。 */
  preReason: Exclude<ZeroReason, 'capped'> | null;
}

export interface PlanDayInput {
  referees: readonly RefereeDay[];
  /** userId → 他的推广人(没有则 null)。调用方查好传进来。 */
  parents: ReadonlyMap<string, string | null>;
  /** 结算那一刻 ACTIVE 的推广人。 */
  activeReferrers: ReadonlySet<string>;
  rates: ReferralRateConfig;
  /** 推广人 → 活动加成(万分比)。 */
  boostBpsByReferrer?: ReadonlyMap<string, number>;
}

/**
 * 一天所有下线 → 按推广人分好组的待写行。
 * 链上每一级、每个场馆**都出一行**(金额可能为 0,原因写清)—— 一级行还是里程碑累计投注的来源。
 * 环路守卫与旧逐局那套一致:种子里先放下线自己,走回来就停。
 */
export function planReferralDay(input: PlanDayInput): Map<string, PlannedRow[]> {
  const out = new Map<string, PlannedRow[]>();
  if (input.rates.levels < 1) return out;
  for (const r of input.referees) {
    const seen = new Set<string>([r.refereeId]);
    let current: string = r.refereeId;
    for (let level = 1; level <= input.rates.levels; level++) {
      const referrerId = input.parents.get(current) ?? null;
      if (!referrerId || seen.has(referrerId)) break;
      seen.add(referrerId);
      const active = input.activeReferrers.has(referrerId);
      const boostBps = active ? (input.boostBpsByReferrer?.get(referrerId) ?? 0) : 0;
      for (const v of r.venues) {
        if (v.turnoverCents <= 0n) continue;
        const baseRate = referralRateFor(input.rates, v.venueKey, v.categoryKey, level);
        const rate = boostedPerWan(baseRate, boostBps);
        let preReason: PlannedRow['preReason'] = null;
        if (!r.effective) preReason = 'not_effective';
        else if (!active) preReason = 'referrer_inactive';
        else if (baseRate <= 0) preReason = 'no_rate';
        const base = preReason ? 0n : commissionOf(v.turnoverCents, baseRate);
        const gross = preReason ? 0n : commissionOf(v.turnoverCents, rate);
        if (!preReason && gross === 0n) preReason = 'below_one_cent';
        const rows = out.get(referrerId) ?? [];
        rows.push({
          referrerId, refereeId: r.refereeId, venueKey: v.venueKey, venueName: v.venueName,
          categoryKey: v.categoryKey, level, turnoverCents: v.turnoverCents,
          ratePerWan: preReason === null || preReason === 'below_one_cent' ? rate : baseRate,
          base, gross, preReason,
        });
        out.set(referrerId, rows);
      }
      current = referrerId;
    }
  }
  return out;
}

/** 行的确定顺序:封顶与加成都按它依次扣,重跑结论不变。 */
export function sortRows<T extends { level: number; refereeId: string; venueKey: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) =>
    a.level - b.level
    || (a.refereeId < b.refereeId ? -1 : a.refereeId > b.refereeId ? 1 : 0)
    || (a.venueKey < b.venueKey ? -1 : a.venueKey > b.venueKey ? 1 : 0));
}

export interface DayTotals { baseTotal: bigint; grossTotal: bigint }
export function dayTotals(rows: readonly PlannedRow[]): DayTotals {
  let baseTotal = 0n; let grossTotal = 0n;
  for (const r of rows) { baseTotal += r.base; grossTotal += r.gross; }
  return { baseTotal, grossTotal };
}

/**
 * 封顶剩余额度:两道取更紧的一道;都没配返回 null(不限)。负数夹 0。
 * `lifetimePaid` = 旧逐局佣金 + 新按天佣金;`dayPaid` = 这个结算日已入账的新按天佣金。
 */
export function capRoom(a: { lifetimeCap: bigint; dailyCap: bigint; lifetimePaid: bigint; dayPaid: bigint }): bigint | null {
  let room: bigint | null = null;
  if (a.lifetimeCap > 0n) room = a.lifetimeCap - a.lifetimePaid;
  if (a.dailyCap > 0n) {
    const d = a.dailyCap - a.dayPaid;
    room = room === null || d < room ? d : room;
  }
  return room === null ? null : room > 0n ? room : 0n;
}

/**
 * 原价与加成价各过同一道封顶,差额就是「想从活动额度里多拿的」。
 * 按毛额差扣额度的形态是「被封顶截掉的那部分没发出去,额度却用掉了」(与返水侧同一条口径)。
 */
export function cappedTotals(t: DayTotals, room: bigint | null): { baseAllowed: bigint; grossAllowed: bigint; wantExtra: bigint } {
  const clamp = (v: bigint) => (room === null || v <= room ? v : room);
  const baseAllowed = clamp(t.baseTotal);
  const grossAllowed = clamp(t.grossTotal);
  return { baseAllowed, grossAllowed, wantExtra: grossAllowed > baseAllowed ? grossAllowed - baseAllowed : 0n };
}

export interface SettledRow extends PlannedRow {
  baseCents: bigint;
  amountCents: bigint;
  zeroReason: ZeroReason | null;
}

/**
 * 把「允许的原价合计 + 实际扣到的加成」分回每一行。
 *
 * 1. 原价按固定顺序依次填,填满 `baseAllowed` 为止;
 * 2. 加成只分给原价**整行填满**的行,每行最多 `gross − base`,按同一顺序填满 `taken` 为止。
 *
 * 为什么一定分得完:没被封顶时容量 = 加成价合计 − 原价合计 ≥ taken;原价被封顶时
 * 加成价也被封顶到同一个数,想要的额外是 0;只有加成价被封顶时所有原价行都是满的,
 * 容量 = 加成价合计 − 原价合计 ≥ 封顶 − 原价合计 = 想要的 ≥ taken。
 * 所以 **各行之和恒等于入账额**,而且每行 amount ≥ base(单测钉着)。
 */
export function allocateDay(rows: readonly PlannedRow[], baseAllowed: bigint, taken: bigint): SettledRow[] {
  let baseLeft = baseAllowed;
  let extraLeft = taken;
  return sortRows(rows).map((r) => {
    const baseCents = r.base <= baseLeft ? r.base : baseLeft;
    baseLeft -= baseCents;
    let extra = 0n;
    if (baseCents === r.base && r.gross > r.base && extraLeft > 0n) {
      const room = r.gross - r.base;
      extra = room <= extraLeft ? room : extraLeft;
      extraLeft -= extra;
    }
    const amountCents = baseCents + extra;
    let zeroReason: ZeroReason | null = null;
    if (amountCents === 0n) zeroReason = r.preReason ?? 'capped';
    return { ...r, baseCents, amountCents, zeroReason };
  });
}

// ── 配置读取的纯口径(`referralConfig.ts` 包一层 Tenant)───────────────────────

function sanitizeRow(raw: unknown, levels: number): number[] | null {
  if (!Array.isArray(raw)) return null;
  const out: number[] = [];
  for (let i = 0; i < levels; i++) out.push(isValidPerWan(raw[i]) ? raw[i] : 0);
  return out;
}

function sanitizeMap(raw: unknown, levels: number): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const row = sanitizeRow(v, levels);
    if (row) out[k] = row;
  }
  return out;
}

export function referralRateConfigFrom(loyalty: Record<string, unknown>): ReferralRateConfig {
  const lv = loyalty.referralRateLevels;
  const levels = typeof lv === 'number' && Number.isInteger(lv) && lv >= 1 && lv <= MAX_REFERRAL_LEVELS ? lv : 0;
  return {
    levels,
    byCategory: sanitizeMap(loyalty.referralRateByCategory, levels),
    byVenue: sanitizeMap(loyalty.referralRateByVenue, levels),
  };
}

/** 至少有一个比例 > 0。 */
export function anyRate(cfg: ReferralRateConfig): boolean {
  const rows = [...Object.values(cfg.byCategory), ...Object.values(cfg.byVenue)];
  return cfg.levels > 0 && rows.some((r) => r.some((v) => v > 0));
}

// ── 保存校验(接口层抛 DomainError,文案在这里)────────────────────────────────

export const REFERRAL_RATE_KEYS = [
  'referralRateLevels', 'referralRateByCategory', 'referralRateByVenue',
  'referralMinDepositCents', 'referralMinTurnoverCents',
] as const;

export interface RateSaveCheck {
  /** 合并后的 loyalty 块(本次请求的新键已并进去)。 */
  merged: Record<string, unknown>;
  /** 把 key 换成运营看得懂的名字(大类名 / 场馆名)。不给就原样显示 key。 */
  labelOf?: (kind: '大类' | '场馆', key: string) => string;
}

/**
 * 请求带了五个新键中任一个时才调(VIP 等页面保存 loyalty 时不带这些键,不许被这道闸拒掉)。
 * 返回第一条错误文案;全部合格返回 null。
 */
export function rateSaveError(c: RateSaveCheck): string | null {
  const m = c.merged;
  const lv = m.referralRateLevels;
  if (!(typeof lv === 'number' && Number.isInteger(lv) && lv >= 1 && lv <= MAX_REFERRAL_LEVELS)) {
    return '请先选择发几级佣金(1~3 级)';
  }
  if (typeof m.referralMinDepositCents !== 'number' || typeof m.referralMinTurnoverCents !== 'number') {
    return '请先填写有效下线门槛:累计充值 / 累计有效投注(可填 0 表示不设门槛)';
  }
  const name = (kind: '大类' | '场馆', k: string) => c.labelOf?.(kind, k) ?? k;
  for (const [label, key] of [['大类', 'referralRateByCategory'], ['场馆', 'referralRateByVenue']] as const) {
    const map = m[key];
    if (map === undefined) continue;
    if (!map || typeof map !== 'object' || Array.isArray(map)) return `${label}比例格式不对`;
    for (const [k, row] of Object.entries(map as Record<string, unknown>)) {
      if (!Array.isArray(row) || row.length !== lv) {
        return `${label}「${name(label, k)}」的比例要正好填 ${lv} 级(现在是 ${Array.isArray(row) ? row.length : 0} 级)`;
      }
      if (!row.every(isValidPerWan)) return `${label}「${name(label, k)}」的比例要在 0%~100% 之间`;
      const sum = row.reduce((s: number, n: number) => s + n, 0);
      if (sum > PER_WAN_MAX) return `${label}「${name(label, k)}」各级比例合计不能超过 100%`;
    }
  }
  return null;
}

/**
 * 请求里的大类 / 场馆 key 不在本租户 → 丢掉(不拒绝),调用方写一条审计。
 * 拒绝的话,运营删了一个场馆之后整页再也保存不了(页面上那一行早没了,他清不掉)。
 */
export function dropUnknownRateKeys(
  map: Readonly<Record<string, readonly number[]>>, known: ReadonlySet<string>,
): { kept: Record<string, number[]>; dropped: string[] } {
  const kept: Record<string, number[]> = {};
  const dropped: string[] = [];
  for (const [k, v] of Object.entries(map)) {
    if (known.has(k)) kept[k] = [...v]; else dropped.push(k);
  }
  return { kept, dropped };
}
