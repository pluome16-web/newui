// 三方供应商资金闸阈值的**取值层**(纯函数、无 IO、无 `server-only`)。
//
// PRD `docs/prd/2026-09-05-elitehubz-production-readiness.md` §3.9(PO Q2=C)。
// 2026-09-15 战役「三方游戏修复」T02(盘点 #6,PO 定「只许收紧」)改了取值口径,见 `effectiveProviderLimits`。
//
// ── 为什么取值只能有一处 ────────────────────────────────────────────────────
// 同一个阈值有**两个来源**(平台默认 / 租户覆盖)和**三个读方**(无锚入账闸 §3.2 /
// 资金保护态 §3.3 / 提现入口)。读方各拼一遍「租户填了吗?没填用平台的」的话,
// 漂开的形态是:运营在租户后台改了单笔上限,入账闸跟着变了、提现那道没变 ——
// 两边代码单看都对,而玩家的钱卡在中间。所以三个读方一律调 `effectiveProviderLimits`。
//
// 金额一律 BigInt 分,禁浮点。**平台侧存 USD**(运营在表单里敲美元),
// **租户侧存分**(与 `gameLimits` / `adjustLimits` 同一套 `*Cents` 口径)——
// 两侧单位不同是有意的:平台那张卡是给人填的表单,租户那份是程序写的 config。

import { toMinorUnits, ACCOUNT_CURRENCY, formatUsdCents } from './money';
import {
  DEFAULT_UNANCHORED_MAX_PER_TX_CENTS,
  DEFAULT_UNANCHORED_MAX_PER_DAY_CENTS,
} from './unanchoredCreditSpec';
import { DEFAULT_NEGATIVE_BALANCE_THRESHOLD_CENTS } from './fundsHoldSpec';

/** 平台默认悬单判定小时数(PRD §3.4,Q3=A)。**平台级,不给租户覆盖。** */
export const DEFAULT_PENDING_ROUND_HOURS = 24;

/**
 * 租户可覆盖的三个键(`Tenant.config.providerLimits.<provider>.*`)。
 *
 * 这份清单是**结构守卫的锚**:它既要出现在租户 PUT 的 zod 里(少一个 = `z.object()`
 * 静默剥掉,运营改了不生效,2026-08-06 提现三键的教训),也要在这里真的被读 ——
 * 「字段在、没人读」是假配置面的另一半。
 */
export const TENANT_OVERRIDE_KEYS = [
  'unanchoredMaxPerTxCents',
  'unanchoredMaxPerDayCents',
  'negativeBalanceThresholdCents',
] as const;
export type TenantOverrideKey = (typeof TENANT_OVERRIDE_KEYS)[number];

/** 租户页面与拒绝文案用的名字。与平台卡上那三格的叫法一致(去掉单位后缀)。 */
export const TENANT_OVERRIDE_LABELS: Record<TenantOverrideKey, string> = {
  unanchoredMaxPerTxCents: '无锚入账单笔上限',
  unanchoredMaxPerDayCents: '无锚入账单日上限',
  negativeBalanceThresholdCents: '负余额保护阈值',
};

/**
 * **真的读这三个值的供应商**(租户页面按它列组,租户接口按它收)。
 *
 * 判据是「有消费方」,不是「平台卡上有这几格」:今天只有 EliteHubz 的钱包在读
 * (`providerLimitsFor(tenant, ELITEHUBZ_PROVIDER)` 与 `negativeBalanceThresholdFor`)。
 * 列一家没人读的供应商 = 页面能改、执行代码不读 —— 假配置面。
 * `test/providerLimitsTighten.test.ts` 钉着:这里的每一家平台卡上都有这几格、钱包里真的在读。
 */
export const TENANT_LIMIT_PROVIDERS: readonly { key: string; name: string }[] = [
  { key: 'elitehubz', name: 'EliteHubz' },
];

/** 平台卡上的四个字段键(`PROVIDER_FIELDS.<provider>`)。单位 USD。 */
export const PLATFORM_LIMIT_KEYS = [
  'unanchoredMaxPerTx',
  'unanchoredMaxPerDay',
  'negativeBalanceThreshold',
  'pendingRoundHours',
] as const;

export interface ProviderLimits {
  /** 无锚入账单笔上限,分。**0 = 不限**。 */
  unanchoredMaxPerTxCents: bigint;
  /** 无锚入账单日上限,分。**0 = 不限**。 */
  unanchoredMaxPerDayCents: bigint;
  /** 负余额保护阈值,分,**≤ 0**。 */
  negativeBalanceThresholdCents: bigint;
  /** 悬单判定小时数。平台级。 */
  pendingRoundHours: number;
}

export interface EffectiveProviderLimitsInput {
  /** 平台默认:`ProviderIntegration.config`(值是运营敲的 USD 字符串)。 */
  platformConfig: Record<string, unknown> | null | undefined;
  /** 租户覆盖:`Tenant.config.providerLimits[provider]`(值是分)。 */
  tenantOverride: unknown;
}

// ── 解析:取值层与平台接入面的保存校验**共用这一份**(盘点 #19)────────────────
// 保存校验自己写一个正则的形态是:保存那一刻放行了「15%」,取值层读不懂、静默回落默认,
// 界面显示着 15% 而实际按默认跑。守卫钉着保存校验只许调下面这几个函数。

/** USD 串 → 分。认不出来返回 null(**不抛**:配置坏了不该让整条下注链停摆)。 */
export function parseUsdCents(raw: unknown): bigint | null {
  if (raw === undefined || raw === null) return null;
  const s = String(raw).trim();
  if (s === '') return null;
  try {
    return toMinorUnits(s, ACCOUNT_CURRENCY);
  } catch {
    return null;
  }
}

/** 正整数小时。认不出来返回 null。 */
export function parsePositiveHours(raw: unknown): number | null {
  const s = typeof raw === 'string' ? raw.trim() : raw;
  const n = Number(s);
  if (s === '' || s === null || s === undefined) return null;
  if (!Number.isFinite(n) || !Number.isInteger(n) || n <= 0) return null;
  return n;
}

/** 平台卡上的**上限**一格被取值层采纳的值(≥ 0,0 = 不限);不采纳返回 null。 */
export function acceptPlatformCap(raw: unknown): bigint | null {
  const c = parseUsdCents(raw);
  return c !== null && c >= 0n ? c : null;
}

/** 平台卡上的**负余额阈值**一格被取值层采纳的值(≤ 0);不采纳返回 null。 */
export function acceptPlatformThreshold(raw: unknown): bigint | null {
  const c = parseUsdCents(raw);
  return c !== null && c <= 0n ? c : null;
}

/** 分 → bigint。只认整数(number 或整数串);小数 / 非数 / 非有限值一律 null。 */
function centsOf(raw: unknown): bigint | null {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) ? BigInt(raw) : null;
  }
  if (typeof raw === 'string' && /^-?\d+$/.test(raw.trim())) return BigInt(raw.trim());
  if (typeof raw === 'bigint') return raw;
  return null;
}

/** 租户覆盖的**上限**被采纳的值:必须 > 0(0 = 不限只许平台配,PO 定)。 */
export function acceptTenantCap(raw: unknown): bigint | null {
  const c = centsOf(raw);
  return c !== null && c > 0n ? c : null;
}

/** 租户覆盖的**负余额阈值**被采纳的值:必须 ≤ 0。 */
export function acceptTenantThreshold(raw: unknown): bigint | null {
  const c = centsOf(raw);
  return c !== null && c <= 0n ? c : null;
}

/** 平台有效值 = 平台卡 ?? 代码默认。**租户比较的对象就是它**(不是平台卡的原文)。 */
export function platformProviderLimits(platformConfig: Record<string, unknown> | null | undefined): ProviderLimits {
  const p = platformConfig ?? {};
  return {
    unanchoredMaxPerTxCents: acceptPlatformCap(p.unanchoredMaxPerTx) ?? DEFAULT_UNANCHORED_MAX_PER_TX_CENTS,
    unanchoredMaxPerDayCents: acceptPlatformCap(p.unanchoredMaxPerDay) ?? DEFAULT_UNANCHORED_MAX_PER_DAY_CENTS,
    negativeBalanceThresholdCents: acceptPlatformThreshold(p.negativeBalanceThreshold) ?? DEFAULT_NEGATIVE_BALANCE_THRESHOLD_CENTS,
    // 悬单小时数没有租户档 —— 那张报表是平台↔对方的商务动作(PRD §3.4)。
    pendingRoundHours: parsePositiveHours(p.pendingRoundHours) ?? DEFAULT_PENDING_ROUND_HOURS,
  };
}

/** 上限取更严:平台「不限」(0)时租户值照用,否则取两者较小。租户没有有效值 → 平台值。 */
export function stricterCap(platform: bigint, tenant: bigint | null): bigint {
  if (tenant === null) return platform;
  if (platform === 0n) return tenant;
  return tenant < platform ? tenant : platform;
}

/** 负余额阈值取更严:取两者**较大**(更接近 0 = 更早挂保护)。租户没有有效值 → 平台值。 */
export function stricterThreshold(platform: bigint, tenant: bigint | null): bigint {
  if (tenant === null) return platform;
  return tenant > platform ? tenant : platform;
}

/**
 * **取值 = 平台有效值与租户覆盖取更严**(2026-09-15 T02 起;此前是「租户有值就用租户的」)。
 *
 * ⚠️ 勘误(2026-09-15,盘点 #6):原口径是「租户覆盖 ?? 平台默认 ?? 代码默认」,租户可以把上限调到
 * 1e12 分、把负余额阈值调到 −1e12 —— 等于租户自己把两道资金闸关掉。PO 定只许收紧。
 * **租户接口在保存时也拒宽**(`tenantOverrideRejection`),这里仍然取更严:平台以后改严,
 * 已存的租户值自动失效,不用迁移。
 *
 * 四条口径,每一条都有一个静默失效的反面:
 *
 * 1. **上限的 `0` = 不限**(照抄 `gameLimits` 的三态),但**只有平台能配 0**。
 *    租户填 0 被**拒**(回落平台值)—— 不拒的话,一个租户把上限设成 0 就等于自己把闸关掉。
 * 2. **平台是「不限」时,租户值照用** —— 那是租户在一个没有上限的地方给自己加上限,就是收紧。
 * 3. **负余额阈值必须 ≤ 0**。正数是笔误(把 −100 敲成 100),照它执行会让**每个**
 *    余额低于 $100 的正常玩家都被挂上资金保护态 —— 认不出来就回落,不按笔误执行。
 *    这里 `0` 是合法值(含义:任何负余额都进保护),**不是**「不限」。
 * 4. **认不出来的值一律回落到更保守的那一层,不抛错**。阈值坏了应该退回默认继续守着,
 *    而不是把下注链一起弄停 —— fail-closed 的方向在这里是「继续守」,不是「拒绝服务」。
 */
export function effectiveProviderLimits(input: EffectiveProviderLimitsInput): ProviderLimits {
  const plat = platformProviderLimits(input.platformConfig);
  const t = (typeof input.tenantOverride === 'object' && input.tenantOverride !== null
    ? input.tenantOverride
    : {}) as Record<string, unknown>;

  return {
    unanchoredMaxPerTxCents: stricterCap(plat.unanchoredMaxPerTxCents, acceptTenantCap(t.unanchoredMaxPerTxCents)),
    unanchoredMaxPerDayCents: stricterCap(plat.unanchoredMaxPerDayCents, acceptTenantCap(t.unanchoredMaxPerDayCents)),
    negativeBalanceThresholdCents: stricterThreshold(
      plat.negativeBalanceThresholdCents, acceptTenantThreshold(t.negativeBalanceThresholdCents)),
    pendingRoundHours: plat.pendingRoundHours,
  };
}

/**
 * 租户提交的一个覆盖值**比平台有效值宽**时的拒绝文案;不宽返回 null。
 *
 * 宽的定义与取值层同一把尺子:上限 —— 平台不限(0)时任何正数都算收紧,否则大于平台值算宽;
 * 负余额阈值 —— 比平台值更负算宽。文案说清平台值是多少、该怎么填(人话,不写 markdown)。
 */
export function tenantOverrideRejection(key: TenantOverrideKey, platform: ProviderLimits, cents: bigint): string | null {
  const label = TENANT_OVERRIDE_LABELS[key];
  if (key === 'negativeBalanceThresholdCents') {
    const p = platform.negativeBalanceThresholdCents;
    if (cents >= p) return null;
    return `「${label}」不能比平台值宽:平台值是 ${formatUsdCents(p)},你填的是 ${formatUsdCents(cents)}。`
      + `租户这里只能调严 —— 填 ${formatUsdCents(p)} 到 $0.00 之间的数(越接近 0,玩家越早进资金保护态),或留空用平台值。`;
  }
  const p = key === 'unanchoredMaxPerTxCents' ? platform.unanchoredMaxPerTxCents : platform.unanchoredMaxPerDayCents;
  if (p === 0n || cents <= p) return null;
  return `「${label}」不能比平台值宽:平台值是 ${formatUsdCents(p)},你填的是 ${formatUsdCents(cents)}。`
    + `租户这里只能调严 —— 填不超过 ${formatUsdCents(p)} 的数,或留空用平台值。`;
}

/** 租户接口收到的一家供应商的覆盖(zod 解析后的形状:数值 = 设置,null = 删除该键,缺键 = 不动)。 */
export type TenantOverridePatch = Partial<Record<TenantOverrideKey, number | null>>;

/**
 * 把租户接口提交的 `providerLimits` 应用到 config 上(**纯函数,就地改 cfg**);有拒绝时返回第一条拒绝文案,
 * **且一个字都不改**(先全部判完再写)。调用方必须在 `updateTenantConfig` 的锁内调用,拒绝时抛出去让事务回滚。
 *
 * 两条口径:
 * · **只许列在 `TENANT_LIMIT_PROVIDERS` 里的供应商** —— 别的供应商没有读方,存进去就是假配置面;
 * · **与库里已存值相同的值不再判宽**:平台后来改严了,已存值自然变宽;运营在这一页保存别的字段时
 *   表单会把它原样带回来,判宽的话整页保存都会被拒 —— 而这个值取值层早就不采纳了(页面上标着未生效)。
 *   新值(与已存值不同)一律判。
 */
export function applyTenantProviderLimits(
  cfg: Record<string, unknown>,
  patch: Record<string, TenantOverridePatch>,
  platformOf: (provider: string) => ProviderLimits | undefined,
): string | null {
  const known = new Set(TENANT_LIMIT_PROVIDERS.map((p) => p.key));
  const pl = { ...((cfg.providerLimits as Record<string, unknown>) ?? {}) };
  const next: Record<string, Record<string, unknown>> = {};
  for (const [provider, over] of Object.entries(patch)) {
    if (!known.has(provider)) {
      return `没有「${provider}」这家供应商的租户资金闸可配 —— 目前只有 ${[...known].join('、')} 在读这几个阈值。`;
    }
    const platform = platformOf(provider);
    if (!platform) return `读不到 ${provider} 的平台阈值,这次保存没有生效,请稍后重试。`;
    const one = { ...((pl[provider] as Record<string, unknown>) ?? {}) };
    for (const k of TENANT_OVERRIDE_KEYS) {
      const v = over[k];
      if (v === undefined) continue;
      if (v === null) { delete one[k]; continue; }
      if (v !== one[k]) {
        const err = tenantOverrideRejection(k, platform, BigInt(v));
        if (err) return err;
      }
      one[k] = v;
    }
    next[provider] = one;
  }
  for (const [provider, one] of Object.entries(next)) {
    if (Object.keys(one).length === 0) delete pl[provider];
    else pl[provider] = one;
  }
  if (Object.keys(pl).length === 0) delete cfg.providerLimits;
  else cfg.providerLimits = pl;
  return null;
}

/** 租户页面上一格的读侧视图(分都转成字符串,可直接进 JSON)。 */
export interface TenantOverrideFieldView {
  key: TenantOverrideKey;
  label: string;
  /** 平台有效值(分)。上限的 "0" = 不限。 */
  platformCents: string;
  /** 库里存的租户值(分);没存 = null。 */
  storedCents: string | null;
  /** 此刻真正执行的值(分)。 */
  effectiveCents: string;
  /** 存了值但没被采纳(比平台宽 / 认不出)—— 页面要标「已存值未生效」。 */
  storedIgnored: boolean;
}

/** 一家供应商在租户页面上的三格。取值与判「未生效」都走上面同一套函数,页面不另算。 */
export function tenantOverrideView(input: EffectiveProviderLimitsInput): TenantOverrideFieldView[] {
  const plat = platformProviderLimits(input.platformConfig);
  const eff = effectiveProviderLimits(input);
  const t = (typeof input.tenantOverride === 'object' && input.tenantOverride !== null
    ? input.tenantOverride
    : {}) as Record<string, unknown>;
  return TENANT_OVERRIDE_KEYS.map((key) => {
    const platformCents = key === 'unanchoredMaxPerTxCents' ? plat.unanchoredMaxPerTxCents
      : key === 'unanchoredMaxPerDayCents' ? plat.unanchoredMaxPerDayCents : plat.negativeBalanceThresholdCents;
    const effectiveCents = eff[key];
    const raw = t[key];
    const stored = raw === undefined || raw === null ? null : centsOf(raw);
    const accepted = key === 'negativeBalanceThresholdCents' ? acceptTenantThreshold(raw) : acceptTenantCap(raw);
    const hasRaw = raw !== undefined && raw !== null;
    return {
      key,
      label: TENANT_OVERRIDE_LABELS[key],
      platformCents: platformCents.toString(),
      storedCents: stored === null ? null : stored.toString(),
      effectiveCents: effectiveCents.toString(),
      storedIgnored: hasRaw && (accepted === null || accepted !== effectiveCents),
    };
  });
}
