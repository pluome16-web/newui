import type { Tenant } from '@prisma/client';

// VIP config (亚洲模型). Lives under tenant.config.vip — a NEW namespace, distinct
// from config.loyalty (which keeps the referral-commission config untouched).
// See docs/prd/2026-07-12-vip-rebate-bonus.md. Amounts are USD cents (BigInt).

export interface VipTier {
  level: number; // 0-based, = array index after sort
  name: string;
  xpThresholdCents: bigint; // cumulative XP (USD cents of weighted turnover) to reach this level
  levelUpCents: bigint; // 升级礼金 (per level, lifetime once)
  weeklyCents: bigint; // 周礼金(内部标识符沿用 weekly*,幂等键与已发记录挂着它)
  monthlyCents: bigint; // 月礼金
  birthdayCents: bigint; // 生日礼金
  // 周/月礼金的**双门槛**(2026-09-05 PRD):本周期新得经验 ≥ X **或** 本周期到账充值 ≥ Y,任一满足即发。
  // **0 = 这条不启用**(不是不限);两条都 0 = 该档恒不发。判定在 `vipStipendSpec.stipendGate`。
  // ⚠️ 与同表的 `dailyRebateCapCents` 相反 —— 那一列 0 = 不限(`rebate.ts` applyDailyCap)。
  weeklyXpThresholdCents: bigint; // 周礼金 · 本周期经验门槛(与 xpThresholdCents 同单位,但那是终身累计、用来升级)
  monthlyXpThresholdCents: bigint; // 月礼金 · 本周期经验门槛
  weeklyDepositCents: bigint; // 周礼金 · 本周期到账充值门槛(USD 分,按 DepositOrder.creditedAt 归期)
  monthlyDepositCents: bigint; // 月礼金 · 本周期到账充值门槛
  dailyRebateCapCents: bigint; // 单日返水上限(0 = 不限)
}

const $ = (dollars: number): bigint => BigInt(Math.round(dollars * 100));

// System default recommendation (§3.8). Tenants may override the whole table via
// config.vip.tiers. Thresholds/amounts are the frozen STRUCTURE; tenants tune values.
export const DEFAULT_VIP_TIERS: VipTier[] = [
  // 周/月经验门槛的默认数**沿用原「活跃门槛」的数**(PRD D-1,PO 2026-09-05 裁定);
  // 充值门槛默认 0 = 不启用(D-2)。经验 ≤ 打码,所以同数当经验门槛比原来略严,CHANGELOG 明写。
  //         name          XP门槛$    升级$  周$   月$    生日$  周经验门槛$ 月经验门槛$ 日返上限$
  row(0, '青铜 Bronze', 0, 0, 0, 0, 0, 0, 0, 50),
  row(1, '白银 Silver', 1_000, 2, 0, 0, 5, 0, 0, 50),
  row(2, '黄金 Gold', 5_000, 8, 2, 0, 8, 200, 800, 100),
  row(3, '铂金 Platinum', 20_000, 18, 8, 28, 18, 500, 2_000, 200),
  row(4, '钻石 Diamond', 80_000, 48, 18, 68, 48, 1_000, 4_000, 400),
  row(5, '大师 Master', 300_000, 98, 38, 128, 98, 3_000, 12_000, 800),
  row(6, '宗师 Grandmaster', 1_000_000, 188, 58, 288, 188, 8_000, 32_000, 1_500),
  row(7, '王者 King', 3_000_000, 488, 128, 688, 488, 20_000, 80_000, 3_000),
  row(8, '传奇 Legend', 10_000_000, 988, 288, 1_288, 988, 50_000, 200_000, 6_000),
  row(9, '至尊 Supreme', 30_000_000, 2_888, 588, 2_888, 2_888, 100_000, 400_000, 12_000),
];

function row(level: number, name: string, thr: number, up: number, wk: number, mo: number, bd: number, wkXp: number, moXp: number, cap: number): VipTier {
  return {
    level, name, xpThresholdCents: $(thr),
    levelUpCents: $(up), weeklyCents: $(wk), monthlyCents: $(mo), birthdayCents: $(bd),
    weeklyXpThresholdCents: $(wkXp), monthlyXpThresholdCents: $(moXp),
    weeklyDepositCents: 0n, monthlyDepositCents: 0n,
    dailyRebateCapCents: $(cap),
  };
}

function vipCfg(tenant?: Tenant | null): Record<string, unknown> {
  const cfg = (tenant?.config as Record<string, unknown> | null) ?? {};
  return (cfg.vip as Record<string, unknown> | undefined) ?? {};
}

// VIP off by default. When off: no XP accrual, no display, no rebate/gifts.
export function vipEnabled(tenant?: Tenant | null): boolean {
  return vipCfg(tenant).enabled === true;
}

// Active tier list (tenant override or system default), normalized: sorted by
// threshold ascending, level = index. Invalid/empty override → defaults.
// NOTE: levels are POSITIONAL — a dropped/malformed row shifts the mapping, and
// materialized levels are only-up (permanent). The admin config UI (P4) MUST
// validate the full table on save (reject malformed rows) so a botched override
// can't silently corrupt the level↔threshold mapping here. See PRD §5.
export function getVipTiers(tenant?: Tenant | null): VipTier[] {
  const raw = vipCfg(tenant).tiers;
  if (!Array.isArray(raw) || raw.length === 0) return DEFAULT_VIP_TIERS;
  const big = (v: unknown): bigint => {
    try { return BigInt(Math.max(0, Math.floor(Number(v) || 0))); } catch { return 0n; }
  };
  const parsed = raw
    .map((t) => t as Record<string, unknown>)
    .filter((t) => typeof t.name === 'string')
    .map((t) => ({
      level: 0,
      name: String(t.name),
      xpThresholdCents: big(t.xpThresholdCents),
      levelUpCents: big(t.levelUpCents),
      weeklyCents: big(t.weeklyCents),
      monthlyCents: big(t.monthlyCents),
      birthdayCents: big(t.birthdayCents),
      // 旧键 `weeklyActiveCents` / `monthlyActiveCents` 已作废(PO 2026-09-05 定:不迁移、不读、不删)——
      // 存量 jsonb 里残留它也只是个死键。
      weeklyXpThresholdCents: big(t.weeklyXpThresholdCents),
      monthlyXpThresholdCents: big(t.monthlyXpThresholdCents),
      weeklyDepositCents: big(t.weeklyDepositCents),
      monthlyDepositCents: big(t.monthlyDepositCents),
      dailyRebateCapCents: big(t.dailyRebateCapCents),
    }))
    .sort((a, b) => (a.xpThresholdCents < b.xpThresholdCents ? -1 : a.xpThresholdCents > b.xpThresholdCents ? 1 : 0))
    .map((t, i) => ({ ...t, level: i }));
  return parsed.length ? parsed : DEFAULT_VIP_TIERS;
}

// Highest tier level whose xpThreshold is met by `xp`. Pure.
export function vipLevelForXp(xp: bigint, tiers: VipTier[]): number {
  let level = 0;
  for (const t of tiers) if (xp >= t.xpThresholdCents) level = t.level;
  return level;
}

// The tier for a materialized level. If the exact level is missing (e.g. an operator
// shrank the tier table below a user's only-up level), clamp DOWN to the highest tier
// whose level ≤ target — NOT tiers[0], which would collapse a high-VIP user to VIP0's
// smallest cap. tiers are level-ascending (getVipTiers re-levels by index).
export function tierAt(tiers: VipTier[], level: number): VipTier {
  const exact = tiers.find((t) => t.level === level);
  if (exact) return exact;
  let best = tiers[0];
  for (const t of tiers) if (t.level <= level) best = t;
  return best;
}

// ---- 四件套礼金配置 (§3.4 / §5) --------------------------------------------

export type VipRewardKind = 'levelUp' | 'weekly' | 'monthly' | 'birthday';

export interface RewardWagerCfg {
  wagerX: number;      // 打码倍数 (0 = 免打码直入余额;≥1 = 建锁定奖金 required = 金额×wagerX)
  expiryDays: number;  // 需打码时锁定奖金过期天数
  scope: unknown;      // 打码游戏范围 (WagerScope | null);解析交给发放侧 (gamePlane)
}

const intIn = (v: unknown, lo: number, hi: number, dflt: number): number => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= lo && n <= hi ? n : dflt;
};

// Per-gift 打码配置。默认:1× 打码、30 天过期、范围随礼金自身 scope(缺省→发放侧回退全游戏)。
export function rewardWagerCfg(tenant: Tenant | null | undefined, kind: VipRewardKind): RewardWagerCfg {
  const r = (vipCfg(tenant).rewards as Record<string, unknown> | undefined)?.[kind] as Record<string, unknown> | undefined;
  const wagerX = (() => { const n = Math.floor(Number(r?.wagerX)); return Number.isFinite(n) && n >= 0 ? Math.min(100, n) : 1; })();
  const expiryDays = intIn(r?.expiryDays, 1, 3650, 30);
  return { wagerX, expiryDays, scope: r?.scope ?? null };
}

// 周礼金结算日 (ISO 周几 1=一..7=日,默认 1)。
export function weeklyStipendDay(tenant: Tenant | null | undefined): number {
  return intIn(vipCfg(tenant).weeklyStipendDay, 1, 7, 1);
}
// 月礼金结算日 (每月几号 1–28 防月末缺日,默认 1)。
export function monthlyStipendDay(tenant: Tenant | null | undefined): number {
  return intIn(vipCfg(tenant).monthlyStipendDay, 1, 28, 1);
}

// 周/月礼金的租户开关(2026-09-05 PRD §3.2)。**未配 = 开**,存量租户零回填 ——
// 与 `referralEnabled` / `checkinEnabled` 同一形状(`typeof v === 'boolean' ? v : true`)。
// 关闭的语义在 `vipRewards.settleStipend`:结算日命中 → 先推进水位再返回,**关闭期间的周期不补发**(D-3)。
function stipendSwitch(tenant: Tenant | null | undefined, key: 'weeklyEnabled' | 'monthlyEnabled'): boolean {
  const v = vipCfg(tenant)[key];
  return typeof v === 'boolean' ? v : true;
}
export function weeklyEnabled(tenant: Tenant | null | undefined): boolean {
  return stipendSwitch(tenant, 'weeklyEnabled');
}
export function monthlyEnabled(tenant: Tenant | null | undefined): boolean {
  return stipendSwitch(tenant, 'monthlyEnabled');
}
// 生日礼金资格:生日设置满 N 天 (默认 30)。
export function birthdayMinSetDays(tenant: Tenant | null | undefined): number {
  return intIn(vipCfg(tenant).birthdayMinSetDays, 0, 3650, 30);
}

// 返水最低领取门槛(分,默认 $10;领取制 PRD 2026-07-13)。0 = 无门槛;上限 $1M 防误配。
// 复用 intIn(与其余 vip 配置读取同一 clamp/fail-safe 惯例:越界/非法回退默认)。
export function rebateClaimMinCents(tenant: Tenant | null | undefined): bigint {
  return BigInt(intIn(vipCfg(tenant).rebateClaimMinCents, 0, 100_000_000, 1000));
}
