import type { Tenant } from '@prisma/client';
import { referralRateConfigFrom, anyRate, type ReferralRateConfig } from './referralDailySpec';

// 推广返佣配置(读 tenant.config.loyalty 的 referral 部分)。原与旧 VIP 定级逻辑同居
// src/lib/vip.ts;VIP 重构 P4 退役旧 vip.ts 时拆出为独立模块(返佣不受 VIP 改动影响)。

// 只读 `config` 的取值函数收 `Pick<Tenant, 'config'>`(T13a,2026-09-19):放松判定(`controlWeakening.ts`)手里只有
// 一份 config 快照、没有 Tenant 行,要按同一段取值口径比「改前 / 改后」。对 `Tenant` 完全兼容,既有调用点不用动。
export type ConfigCarrier = Pick<Tenant, 'config'>;

function loyaltyConfig(tenant?: ConfigCarrier | null): Record<string, unknown> {
  const cfg = (tenant?.config as Record<string, unknown> | null) ?? {};
  const l = cfg.loyalty;
  return l && typeof l === 'object' ? (l as Record<string, unknown>) : {};
}

// ── 全民推广按有效投注计佣(PRD `2026-09-17-referral-turnover-commission` §3.1)──────────────
// 旧的「逐局净亏 × 各级比例」三个键(多级比例 / 单级比例 / 要求下线已充值)已退役:
// 库里的存量值留着不读,只剩 `hadLegacyReferralRates` 用来判「这个站点以前有没有推广计划」
// —— 老租户切换到新规则、还没保存新比例的那段时间,入口不能消失(旧待领佣金要能领)。

/** 按大类 / 场馆的比例配置(已按级数夹过)。没配级数时 `levels = 0`,一分不发。 */
export function referralRateConfig(tenant?: Tenant | null): ReferralRateConfig {
  return referralRateConfigFrom(loyaltyConfig(tenant));
}

/** 有效下线门槛 X:累计到账充值(USD 分)。**没有默认值**(PO 2026-09-17),没填返回 null。 */
export function referralMinDepositCents(tenant?: Tenant | null): bigint | null {
  const v = loyaltyConfig(tenant).referralMinDepositCents;
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? BigInt(v) : null;
}

/** 有效下线门槛 Y:累计有效投注(USD 分),只用于里程碑数人。没填返回 null。 */
export function referralMinTurnoverCents(tenant?: Tenant | null): bigint | null {
  const v = loyaltyConfig(tenant).referralMinTurnoverCents;
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? BigInt(v) : null;
}

/**
 * 新规则起算时刻(PO 7A:运营第一次合格保存新比例的那一刻)。**只由租户配置接口在服务端写入**,
 * 请求体里带它会被忽略。没起算返回 null —— 结算任务跳过、玩家页显示「规则调整中」、里程碑暂停。
 */
export function referralTurnoverSince(tenant?: Tenant | null): Date | null {
  const v = loyaltyConfig(tenant).referralTurnoverSince;
  if (typeof v !== 'string') return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t) : null;
}

export type ReferralRuleState = 'active' | 'adjusting';
/** 新规则生效了没有(玩家页、设置页横幅共用)。 */
export function referralRuleState(tenant?: Tenant | null): ReferralRuleState {
  return referralTurnoverSince(tenant) ? 'active' : 'adjusting';
}

/** 这个站点以前按旧规则配过比例吗(只用于判入口要不要显示,不参与任何计佣)。 */
export function hadLegacyReferralRates(tenant?: Tenant | null): boolean {
  const l = loyaltyConfig(tenant);
  const levels = l.referralLevels;
  const single = l.referralCommissionBps;
  return (Array.isArray(levels) && levels.some((n) => typeof n === 'number' && n > 0))
    || (typeof single === 'number' && single > 0);
}

/** 这个租户到底有没有推广计划(新规则起算过 / 配过新比例 / 以前按旧规则配过)。 */
export function referralConfigured(tenant?: Tenant | null): boolean {
  return referralTurnoverSince(tenant) !== null || anyRate(referralRateConfig(tenant)) || hadLegacyReferralRates(tenant);
}

/**
 * 推广计划此刻处于哪一档(2026-09-11,返佣盘点 #2)。玩家推广页、个人中心菜单、头像下拉共用。
 *
 * - `unconfigured` **从没配过**:没有返佣比例,也没有里程碑 —— 这个站点根本没有推广计划;
 * - `off`          配过,但运营关了总开关 —— 不再产生新佣金与里程碑奖金,已算出的佣金照常能领;
 * - `on`           在跑(新规则还没起算时也算 `on`,由 `referralRuleState` 再分「调整中」)。
 */
export type ReferralProgramState = 'on' | 'off' | 'unconfigured';

export function referralProgramState(tenant?: Tenant | null): ReferralProgramState {
  if (!referralConfigured(tenant) && referralMilestones(tenant).length === 0) return 'unconfigured';
  return referralEnabled(tenant) ? 'on' : 'off';
}

/**
 * 玩家端要不要显示「推广返佣」入口。**只有「从没配过」才藏**(PO 2026-09-11 批的方案)——
 * 关掉的仍要能进去领已算出的佣金,藏了入口等于把领取的门一起拿走。
 * 个人中心菜单(桌面 + 移动)与头像下拉都从这里取,各判一遍会一处藏了、另一处还在。
 */
export function referralEntryVisible(tenant?: Tenant | null): boolean {
  return referralProgramState(tenant) !== 'unconfigured';
}

/** 里程碑奖金的打码倍数默认值。后台表单预填也引用它(返佣盘点 #12:原来表单里另抄了一个 1)。 */
export const DEFAULT_MILESTONE_WAGERING = 1;

// Wagering multiplier applied to a referral MILESTONE reward before it becomes
// withdrawable (D-1). >0 → the reward is granted as a LOCKED bonus that must be
// wagered reward×multiplier first; 0 → paid as cash (legacy). Default 1×.
export function referralMilestoneWageringMultiplier(tenant?: Tenant | null): number {
  const v = loyaltyConfig(tenant).referralMilestoneWagering;
  return typeof v === 'number' && v >= 0 ? Math.round(v) : DEFAULT_MILESTONE_WAGERING;
}

/**
 * 里程碑锁定奖金的有效期(天)。默认 30。
 *
 * 2026-08-08 补:此前**写死在发放代码里**,而后台配置页正在向运营描述这个数字
 * (「30 天未完成则过期没收」)—— 运营以为能调,实际连改数据库都改不了。
 * 这是「反向假配置面」:界面在解释一个参数,而那个参数根本不存在。
 *
 * 下限 1 天:0 会让奖金在发出的同一刻就过期,那不是一个运营会想要的配置,
 * 而它的表现是「发了但玩家永远看不到」——静默且极难排查。
 */
export const DEFAULT_MILESTONE_EXPIRY_DAYS = 30;

export function referralMilestoneExpiryDays(tenant?: Tenant | null): number {
  const v = loyaltyConfig(tenant).referralMilestoneExpiryDays;
  return typeof v === 'number' && v >= 1 ? Math.round(v) : DEFAULT_MILESTONE_EXPIRY_DAYS;
}

// 返佣总开关(租户管理员可在后台关掉,2026-08-07 用户定)。
// **默认开** —— 与关掉它之前的行为一致;把默认改成关会让所有已配好比例的租户
// 在升级那一刻静默停发,而「停发」这件事没有任何界面会主动告诉运营。
//
// 关掉只停**新的计提**,不动已经算出来的待结算佣金 ——
// 那笔钱是推广人已经挣到的,开关是运营策略,不是没收工具。
export function referralEnabled(tenant?: Tenant | null): boolean {
  return referralEnabledFromConfig(tenant?.config);
}

/** 同一个判定的「收整包 config」形态 —— 配置写入口在锁内比较改前改后时手里只有 config(`switchOffSpec`)。 */
export function referralEnabledFromConfig(config: unknown): boolean {
  const cfg = config && typeof config === 'object' ? (config as Record<string, unknown>) : {};
  const l = cfg.loyalty && typeof cfg.loyalty === 'object' ? (cfg.loyalty as Record<string, unknown>) : {};
  return typeof l.referralEnabled === 'boolean' ? l.referralEnabled : true;
}

// 单个推广人的佣金封顶(USD 分)。0 / 未配 = 不限。
// 两道各自独立:终身封顶挡「一个号长期薅」,单日封顶挡「一天之内爆量」。
// **按币种各算各的** —— 跨币种相加需要汇率,而汇率一变,封顶就会追溯性地改变
// 历史上那些注该不该发,那是比不封顶更糟的形态。
export function referralLifetimeCapCents(tenant?: ConfigCarrier | null): bigint {
  const v = loyaltyConfig(tenant).referralLifetimeCapCents;
  return typeof v === 'number' && v > 0 ? BigInt(Math.round(v)) : 0n;
}
export function referralDailyCapCents(tenant?: ConfigCarrier | null): bigint {
  const v = loyaltyConfig(tenant).referralDailyCapCents;
  return typeof v === 'number' && v > 0 ? BigInt(Math.round(v)) : 0n;
}

/**
 * 「今天」的起点(UTC 时刻),锚在**租户时区的自然日边界**上。
 *
 * 绝不能写成「此刻往回 24 小时」—— 那样窗口每分钟都在前移,同一笔佣金
 * 会在不同时刻落进不同的窗口,日封顶就成了一个谁也说不清的数
 * (亏损返现的周期键 2026-07-23 正是这么炸的,见 change-discipline「时钟 = 此刻」)。
 */
export function referralDayStart(now: Date, tzOffsetMin: number): Date {
  const shifted = new Date(now.getTime() + tzOffsetMin * 60_000);
  const dayKey = shifted.toISOString().slice(0, 10);
  return new Date(new Date(`${dayKey}T00:00:00.000Z`).getTime() - tzOffsetMin * 60_000);
}

/** 最低领取门槛默认值(USD 分,即 $1)。后台表单预填也引用它(返佣盘点 #12)。 */
export const DEFAULT_REFERRAL_MIN_CLAIM_CENTS = 100;

// Minimum accrued commission (USD cents) a referrer must reach to claim.
export function referralMinClaimCents(tenant?: ConfigCarrier | null): bigint {
  const v = loyaltyConfig(tenant).referralMinClaimCents;
  return typeof v === 'number' && v >= 0 ? BigInt(Math.round(v)) : BigInt(DEFAULT_REFERRAL_MIN_CLAIM_CENTS);
}

// Referral milestones: reward (USD cents) when the referrer reaches N effective
// invites(新规则:累计充值 ≥ X 且累计有效投注 ≥ Y 的一级下线). Sorted ascending by invites.
export interface ReferralMilestone { invites: number; rewardCents: number }
export function referralMilestones(tenant?: Tenant | null): ReferralMilestone[] {
  const raw = loyaltyConfig(tenant).referralMilestones;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((m) => m as Record<string, unknown>)
    .filter((m) => typeof m.invites === 'number' && typeof m.rewardCents === 'number')
    .map((m) => ({ invites: Math.round(m.invites as number), rewardCents: Math.round(m.rewardCents as number) }))
    .filter((m) => m.invites > 0 && m.rewardCents > 0)
    .sort((a, b) => a.invites - b.invites);
}
