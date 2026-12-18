import 'server-only';
import { prisma } from './prisma';
import { ensureProviderIntegration, providerConfigValue } from './providerIntegration';
import {
  normalizeCurrencies, vendorSupports, currencyGatedProviders, vendorCurrencyState, vendorKeyOf,
  type CurrencyGates, type SourceCurrencyGate, type VendorCurrencyState,
} from './providerVendorSpec';

/**
 * **厂牌币种数据的读写层**(2026-09-05,T15)。全项目唯一碰 `ProviderVendor` 表的模块。
 *
 * 判定不在这里 —— 在 `providerVendorSpec.ts`(纯层,有单测)。这里只做两件事:
 * 目录同步把对方清单落库、页面与接口把闸取出来。
 *
 * ── 三条口径 ────────────────────────────────────────────────────────────────
 * ① **无租户维度**。厂牌支持哪些币种是平台与供应商之间的事实,与租户无关 ——
 *    和 `ProviderGame` 同一档(`tenantScopeGuard` 只扫带 `tenantId` 的模型,这张表不在其列)。
 * ② **只 upsert,不删**。对方某一轮少返回一个厂牌时**不删行**:删了就再也说不出
 *    「上次见到它是什么时候」,而那正是排查「这家怎么突然灰了」要看的第一个数。
 *    陈旧由 `seenAt` 表达。
 * ③ **`fetched` 的判据是「这个来源有没有行」,不是「本轮拉没拉到」**。对方接口挂一天
 *    不该让昨天拉到的清单失效 —— 那会让上架页在对方抖动时反复在两种形态间跳。
 *    真正需要被看见的是「拉不到」这件事本身,它由目录同步的 summary → 服务状况页标黄承担。
 */

export interface ProviderVendorInput {
  vendorCode: string;
  vendorName: string;
  supportedCurrencies: string[];
}

export interface SaveVendorsResult {
  /** 本轮落库的厂牌数。 */
  upserted: number;
  /** 其中**不含本站结算币种**的厂牌数 —— 目录同步把它回显给运营(不标黄:这是事实不是故障)。 */
  unsupported: number;
}

/**
 * 落库一轮厂牌清单。`currency` 只用来算回显的那个计数,**不参与落库内容** ——
 * 存的是对方声明的全部币种,本站币种哪天改了,判定跟着改,不用回填。
 */
export async function saveProviderVendors(
  provider: string,
  rows: readonly ProviderVendorInput[],
  currency: string,
): Promise<SaveVendorsResult> {
  const now = new Date();
  let unsupported = 0;
  for (const r of rows) {
    // 归一化在这里再兜一次:调用方已经归过,但这个函数是**落库的唯一入口**,
    // 下一个调用方(第二家聚合商)未必记得归。列注释承诺「落库即已归一化」,
    // 承诺要由写入口自己保证,不能靠调用方纪律。
    const currencies = normalizeCurrencies(r.supportedCurrencies);
    if (!vendorSupports(currencies, currency)) unsupported++;
    await prisma.providerVendor.upsert({
      where: { provider_vendorCode: { provider, vendorCode: r.vendorCode } },
      update: { vendorName: r.vendorName, supportedCurrencies: currencies, seenAt: now },
      create: { provider, vendorCode: r.vendorCode, vendorName: r.vendorName, supportedCurrencies: currencies, seenAt: now },
    });
  }
  return { upserted: rows.length, unsupported };
}

/**
 * 取**全部受币种闸管的来源**的闸,一次算好交给页面与接口。
 *
 * 受不受管来自 `PROVIDER_CAPS[*].vendorCurrencyGate`(登记表),**不在这里另写名单**。
 * 本站币种取自平台后台「游戏供应商」的 `currency` 字段 —— 与出站请求用的是同一个取值层,
 * 各读一处的形态是闸按 A 币种判、而实际用 B 币种下注。
 *
 * ⚠️ **没配币种的来源不出闸**(不给条目 = 不受管)。理由:`currency` 是 EliteHubz 的必填项,
 * 缺了 `ehConfigured()` 本来就 false、连都连不上,再让币种闸把整家灰掉是第二次报同一件事,
 * 而运营会去查错的地方(去找厂牌,而真正没配的是连接参数)。
 */
export async function currencyGates(): Promise<CurrencyGates> {
  const providers = currencyGatedProviders();
  if (providers.length === 0) return {};
  // 快照就位,下面 `providerConfigValue` 的**同步**取值才可信(裁决 D-07)。
  // 少这一句的形态是进程刚起时币种恒为空串 → 一个来源都不出闸 → 币种闸静默失效,
  // 而页面与接口都不会报任何错。
  await Promise.all(providers.map((p) => ensureProviderIntegration(p)));
  const rows = await prisma.providerVendor.findMany({
    where: { provider: { in: providers } },
    select: { provider: true, vendorCode: true, supportedCurrencies: true },
  });
  const gates: CurrencyGates = {};
  for (const p of providers) {
    const currency = providerConfigValue(p, 'currency').trim();
    if (!currency) continue; // 没配币种 → 不出闸(见上)
    const mine = rows.filter((r) => r.provider === p);
    const vendors: Record<string, boolean> = {};
    for (const r of mine) {
      vendors[r.vendorCode] = vendorSupports(normalizeCurrencies(r.supportedCurrencies), currency);
    }
    const gate: SourceCurrencyGate = { currency, fetched: mine.length > 0, vendors };
    gates[p] = gate;
  }
  return gates;
}

/** 一款游戏的币种档位 + 拒绝时要说出口的两样(厂牌名、本站币种)。 */
export interface GameCurrencyState {
  state: VendorCurrencyState;
  /** 拒绝原因里那个主语。有厂牌名用厂牌名,没有就回落到来源名。 */
  vendorLabel: string;
  /** 本站在这家的结算币种;不受管 / 没配时为空串(此时 `state` 恒为 `ok`)。 */
  currency: string;
}

/**
 * 单款上架时的币种判定(接口用)。
 *
 * **厂牌码的取法必须与页面一致**:目录读侧 `catalogMeta` 把厂牌码放在游戏行的 `provider`
 * 字段上(`provider: vendorCode ?? provider`),页面就是拿那个字段去查闸的。这里直接读
 * `ProviderGame` 的两列再走**同一个** `vendorKeyOf` —— 各写一遍回退逻辑的形态是
 * 页面开关点得动、点下去被拒(或者反过来),而两边代码单看都对(纪律 ②ˣ)。
 *
 * 只查一行(`code` 上有唯一索引),不拉整份目录 —— 这条路径每点一次开关就走一次。
 * 自研 / 彩票游戏在 `ProviderGame` 里没有行 → 不受管。
 */
export async function gameCurrencyState(gameCode: string): Promise<GameCurrencyState> {
  const g = await prisma.providerGame.findUnique({
    where: { code: gameCode },
    select: { provider: true, vendorCode: true, vendorName: true },
  });
  if (!g) return { state: 'ok', vendorLabel: '', currency: '' };
  const gates = await currencyGates();
  const key = vendorKeyOf(g.provider, g.vendorCode);
  return {
    state: vendorCurrencyState(g.provider, key, gates),
    vendorLabel: g.vendorName ?? g.vendorCode ?? g.provider,
    currency: gates[g.provider]?.currency ?? '',
  };
}
