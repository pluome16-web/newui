import 'server-only';
import type { Tenant } from '@prisma/client';
import { getProviderIntegration } from './providerIntegration';
import { DomainError } from './domainError';
import {
  effectiveProviderLimits, platformProviderLimits, applyTenantProviderLimits, tenantOverrideView,
  TENANT_LIMIT_PROVIDERS,
  type ProviderLimits, type TenantOverridePatch, type TenantOverrideFieldView,
} from './providerLimitsSpec';

/**
 * 三方供应商资金闸阈值的**唯一取值入口(IO 侧)**。
 *
 * 判定在纯层 `providerLimitsSpec.effectiveProviderLimits`(平台有效值与租户覆盖取更严,T02 起),
 * 这里只负责把两个来源取出来喂给它:
 *  · 平台默认 = `ProviderIntegration.config`(平台超管在 `/platform/providers` 那张卡上填的 USD);
 *  · 租户覆盖 = `Tenant.config.providerLimits[provider]`(租户后台「资金限额」页填的分)。
 *
 * ── 为什么 IO 这一半也只能有一处 ────────────────────────────────────────────
 * 纯层已经把「谁盖过谁」收成一份了,但**取数**这一半各写一遍照样会漂:
 * 一个读方从 `tenant.config.providerLimits.elitehubz` 取、另一个手滑写成
 * `tenant.config.providerLimits`(少一层),两边都不报错,而其中一个永远拿不到租户的值 ——
 * 表现是「后台改了单笔上限,入账闸跟着变了、提现那道没变」。三个读方
 * (无锚入账闸 §3.2 / 资金保护态 §3.3 / 提现入口)一律调本函数。
 *
 * **读不到就回落默认,不抛**:阈值取不到时该做的是继续按默认守着,而不是把回调链一起弄停
 * (`effectiveProviderLimits` 的口径 4 同源)。
 */
export async function providerLimitsFor(
  tenant: Pick<Tenant, 'config'> | null | undefined,
  provider: string,
): Promise<ProviderLimits> {
  const platformConfig = await platformConfigOf(provider);
  return effectiveProviderLimits({ platformConfig, tenantOverride: tenantOverrideOf(tenant?.config, provider) });
}

async function platformConfigOf(provider: string): Promise<Record<string, unknown> | null> {
  try {
    return (await getProviderIntegration(provider)).values;
  } catch {
    return null; // 读不出平台卡 → 纯层回落代码默认
  }
}

function tenantOverrideOf(config: unknown, provider: string): unknown {
  const cfg = (config as Record<string, unknown> | null) ?? {};
  const byProvider = (cfg.providerLimits as Record<string, unknown> | undefined) ?? {};
  return byProvider[provider];
}

/** 租户提交的资金闸比平台宽 / 供应商不在册时的业务拒绝(→ 400 + 原文,不是 500)。 */
export class ProviderLimitRejectError extends DomainError {}

/**
 * 租户配置接口保存 `providerLimits` 的两步:**锁外**取各家平台有效值(平台卡是另一张表,读它不必进那把行锁),
 * **锁内**调返回的函数应用并判宽(判宽要对着锁内读出的已存值)。有拒绝就抛,`updateTenantConfig` 整笔回滚、库里不落。
 */
export async function prepareTenantProviderLimits(
  patch: Record<string, TenantOverridePatch>,
): Promise<(cfg: Record<string, unknown>) => void> {
  const platforms = new Map<string, ProviderLimits>();
  for (const provider of Object.keys(patch)) {
    if (!TENANT_LIMIT_PROVIDERS.some((p) => p.key === provider)) continue; // 不在册的由纯层给拒绝文案
    platforms.set(provider, platformProviderLimits(await platformConfigOf(provider)));
  }
  return (cfg) => {
    const err = applyTenantProviderLimits(cfg, patch, (p) => platforms.get(p));
    if (err) throw new ProviderLimitRejectError(err);
  };
}

/** 租户「资金限额」页那一块的首屏数据:每家真的读这三个值的供应商一组。 */
export async function tenantProviderLimitsView(
  tenantConfig: unknown,
): Promise<{ provider: string; name: string; fields: TenantOverrideFieldView[] }[]> {
  const out = [];
  for (const p of TENANT_LIMIT_PROVIDERS) {
    out.push({
      provider: p.key,
      name: p.name,
      fields: tenantOverrideView({
        platformConfig: await platformConfigOf(p.key),
        tenantOverride: tenantOverrideOf(tenantConfig, p.key),
      }),
    });
  }
  return out;
}

/**
 * 负余额保护阈值的**唯一取值口**(T22)。
 *
 * ── 为什么它需要一个自己的入口 ──────────────────────────────────────────────
 * 阈值配在**供应商卡**上(`PROVIDER_FIELDS` 里只有 `elitehubz` 这一张卡有这个字段),
 * 而「玩家欠着平台的钱」是**玩家级**的事:把余额压成负的路径有三条,其中两条
 * (充值冲正 / 彩票整期冲正)**根本不属于任何供应商**,拿不到一个诚实的 provider 名。
 * T08 在 `clearFundsHoldOnCredit` 的注释里已经撞到过同一件事,当时是靠短路绕开的。
 *
 * 所以口径定成一句话:**阈值只有一个,长在那张卡上**。三条写方都调本函数 ——
 * 各自 `providerLimitsFor(tenant, '自己那个 provider')` 的形态是「三方退款按 −$100 挂、
 * 充值冲正按代码默认挂」,而后台只有一个输入框,运营改了它以为三条都跟着变了。
 *
 * ⚠️ **哪天第二张卡也有了这个字段**,这里就必须回答「两张卡填了不同的数怎么办」——
 * 那是产品决定(取更严 / 按来源分),不是写页面的人可以顺手定的。
 * `test/negativeBalanceHold.test.ts` 钉住:有第二张卡带这个字段时守卫会红。
 */
export const NEGATIVE_BALANCE_THRESHOLD_PROVIDER = 'elitehubz';

export async function negativeBalanceThresholdFor(
  tenant: Pick<Tenant, 'config'> | null | undefined,
): Promise<bigint> {
  return (await providerLimitsFor(tenant, NEGATIVE_BALANCE_THRESHOLD_PROVIDER)).negativeBalanceThresholdCents;
}
