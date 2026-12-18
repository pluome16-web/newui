/**
 * **厂牌币种闸的口径层**(纯函数、无 IO、无 `server-only`、客户端安全)。
 *
 * 2026-09-05 战役 T15,依据已批 PRD `docs/prd/2026-09-05-elitehubz-production-readiness.md` §3.8 C1。
 *
 * ── 这一层为什么存在 ────────────────────────────────────────────────────────
 * 聚合商下的每个**厂牌**只支持它自己那几种结算币种(EliteHubz staging 实测:14 家里
 * `SupportedCurrencies` 含 USD 的只有 JILI 一家,而目录有 2341 款)。而在这之前上架页
 * 对此一无所知:运营能把不支持本站币种的厂牌整批上架,玩家点进去启动失败 —— 或者更糟,
 * **对方按别的币种记账**,而对方币种体系有 1:100 与 1:1000 的档位,金额差两到三个数量级。
 *
 * 判定抽在这里(而不是写在接口或页面里)有两个理由:
 * ① **同一个判定有四个消费方**:单款上架 PUT、批量上架、列表灰显/标黄、上架开关的禁用态。
 *    各写一遍的形态是「页面上开关点得动、点下去被拒」,或者反过来 ——
 *    页面灰着而接口放行(纪律 ②⁷:一条断言盖多个落点,少一个照样绿)。
 * ② **能喂数据跑**。grep 源码只能证明某个符号出现过,证明不了它此刻返回什么(纪律 ②ˣ)。
 *
 * ── fail-open 还是 fail-closed:这里选了「分三档」,不是二选一 ────────────────
 * 拉不到对方厂牌清单时有两种极端,**两种都不能要**:
 *   · 全判「不支持」→ 对方接口挂一次,**整个上架页当场瘫掉**,运营什么都上不了架;
 *   · 全放行      → 币种闸等于不存在,而它挡的是真金(金额差两三个数量级)。
 * 所以判定是三档,`unknown` 是**独立的一档**而不是 `ok` 的别名:
 *   · `ok`          清单里有这家、且含本站币种 → 放行;
 *   · `unsupported` 清单里有这家、不含本站币种 → **拒绝新上架**(存量不动,见下);
 *   · `unknown`     从来没拉到过清单,或清单里没有这家 → **放行 + 页面写明「币种信息尚未同步」**。
 *
 * `unknown` 取放行(fail-open)的理由是**它不是「判定为不支持」,是「判不出来」**:
 * 我方拿不到证据时,唯一诚实的说法是「不知道」,而按「不知道」去拒绝会把一个
 * 外部接口的抖动变成我方的能力消失。代价写明:这一档下上架的游戏可能确实不支持本站币种,
 * 所以 ① 页面上那一档**必须写出来**(不许静默当成 ok),② 目录同步拉不到清单时
 * **服务状况页要标黄**(判据在 `cronDegraded.ts` 的 `elitehubz-catalog-sync`)——
 * 少了这两条,fail-open 就退化成「没有闸」。
 *
 * ⚠️ **「清单里没有这家」也算 `unknown`,不算 `unsupported`**:游戏行上的厂牌码来自
 * 游戏码前缀,而清单是另一条接口 —— 两边对不上时,那是**我方的映射问题**,
 * 不是「对方声明它不支持 USD」的证据。照 `unsupported` 判会把一批游戏按一个不成立的
 * 理由灰掉,而且没人能从页面上看出原因。
 */

import { PROVIDER_CAPS } from './providerCapabilities';

// ── 币种归一化 ──────────────────────────────────────────────────────────────

/**
 * 对方给的 `SupportedCurrencies` → **大写币种码数组**。
 *
 * ⚠️ **必须同时接住数组与逗号串**:对方文档没有写这个字段的类型,我方拿到的样本
 * (去函 §1.2)是人读的表格「MYR, USD, THB」,而 JSON 里它可能是 `["MYR","USD"]`
 * 也可能是 `"MYR,USD"`。只按一种写的形态是**另一种返回空数组**,而空数组会被判成
 * 「这家一种币都不支持」→ 整家灰掉,且零报错。宁可两种都接。
 *
 * 归一化只做一次、在**落库之前**(见 `ProviderVendor.supportedCurrencies` 的列注释)。
 * 读侧各归一遍的形态是列表说支持、上架说不支持。
 */
export function normalizeCurrencies(raw: unknown): string[] {
  const flat: unknown[] = Array.isArray(raw) ? raw : [raw];
  const out: string[] = [];
  for (const item of flat) {
    if (typeof item !== 'string') continue;
    // 逗号 / 分号 / 竖线 / 斜杠 / 空白 都当分隔符 —— 对方用哪个我方都接得住。
    for (const part of item.split(/[,;|/\s]+/)) {
      const code = part.trim().toUpperCase();
      if (code && !out.includes(code)) out.push(code);
    }
  }
  return out;
}

/** 这一组币种里有没有本站的结算币种。两侧都归一化后比,免得大小写/空格造成假阴。 */
export function vendorSupports(currencies: readonly string[], currency: string): boolean {
  const want = currency.trim().toUpperCase();
  if (!want) return true; // 本站没配币种 = 判不出来,不在这里拒(配齐与否由供应商接入面 fail-closed 管)
  return currencies.some((c) => c.trim().toUpperCase() === want);
}

// ── 闸的形状 ────────────────────────────────────────────────────────────────

export type VendorCurrencyState = 'ok' | 'unsupported' | 'unknown';

/** 一个**来源**(网关 / 直连方)的币种闸。服务端算好整份传给页面,页面不再查库。 */
export interface SourceCurrencyGate {
  /** 本站在这家的结算币种(EliteHubz 取平台后台「游戏供应商」配的 `currency`)。 */
  currency: string;
  /** 厂牌清单**曾经拉到过**。false = 从来没拉到过 → 这家的游戏一律 `unknown`(放行 + 提示)。 */
  fetched: boolean;
  /** 厂牌码 → 支不支持本站币种。**不在这张表里的厂牌是 `unknown`,不是 `unsupported`**(见文件头)。 */
  vendors: Record<string, boolean>;
}

/** 来源键 → 闸。**没有条目 = 这个来源不受币种闸管**(自研、以及没登记厂牌币种的供应商)。 */
export type CurrencyGates = Record<string, SourceCurrencyGate>;

/**
 * **厂牌码的唯一取法。** 目录读侧(`catalogMeta`)把厂牌码放在游戏行的 `provider` 字段上,
 * 写的是 `vendorCode ?? provider` —— 聚合商下是真实厂牌(`JILI`),直连供应商下回落成来源名本身。
 *
 * 这个回退**必须只有一处**:页面从游戏行取、接口从 `ProviderGame` 两列取,
 * 各写一遍 `??` 的形态是两侧对同一款游戏算出不同的键 ——
 * 页面开关点得动、点下去被接口拒(或者反过来:页面灰着而接口放行),而两边代码单看都对。
 */
export function vendorKeyOf(provider: string, vendorCode: string | null | undefined): string {
  return vendorCode ?? provider;
}

/**
 * 一款游戏此刻的币种档位。
 *
 * @param source     一级来源(`ProviderGame.provider`,如 `elitehubz`);自研为 `inhouse`。
 * @param vendorCode 厂牌码,由 `vendorKeyOf` 算出来。**目录读侧把它放在游戏行的 `provider`
 *                   字段上**(`catalogMeta` 里 `provider: vendorCode ?? provider`),
 *                   别去游戏行上找一个叫 vendorCode 的字段 —— 那里没有。
 */
export function vendorCurrencyState(
  source: string | null | undefined,
  vendorCode: string | null | undefined,
  gates: CurrencyGates | null | undefined,
): VendorCurrencyState {
  if (!source || !gates) return 'ok';
  if (!Object.prototype.hasOwnProperty.call(gates, source)) return 'ok'; // 这个来源不受管
  const gate = gates[source];
  if (!gate.fetched) return 'unknown'; // 从来没拉到过清单
  if (!vendorCode) return 'unknown';
  if (!Object.prototype.hasOwnProperty.call(gate.vendors, vendorCode)) return 'unknown'; // 清单里没有这家
  return gate.vendors[vendorCode] ? 'ok' : 'unsupported';
}

/** 这一档挡不挡**新上架**。只有 `unsupported` 挡 —— `unknown` 是判不出来,不是判定为不行。 */
export function blocksPublish(state: VendorCurrencyState): boolean {
  return state === 'unsupported';
}

// ── 给运营看的话 ────────────────────────────────────────────────────────────
//
// 标签短、说明长:标签进表格那一列(游戏状态列宽 130,再长会挤),完整理由进 Tooltip
// 与接口的拒绝原因。**两处用同一个词开头**,运营才能把颜色、标签、原因连成一句话
// (admin-design 的「标签用与说明列同一个词」)。

/** 不支持本站币种的标签。**存量已上架的用同一个词、只换颜色** —— 两个词会被读成两回事。 */
export const VENDOR_CURRENCY_UNSUPPORTED_TAG = '币种不支持';

/** 从来没拉到过厂牌清单的标签。 */
export const VENDOR_CURRENCY_UNKNOWN_TAG = '币种未同步';

/** 列表里灰显那一行的说明(Tooltip)。 */
export function vendorCurrencyUnsupportedHint(currency: string): string {
  return `该厂牌不支持本站结算币种 ${currency} —— 上架了玩家也开不了局,`
    + '或者对方按别的币种记账(对方币种体系有 1:100 与 1:1000 的档位,金额会差两到三个数量级)。'
    + '要用这家厂牌,得先由平台与供应商开通该币种。';
}

/** 存量已上架但不支持的那一行(标黄)。**只提示,不自动下架** —— 下架是产品动作。 */
export function vendorCurrencyLegacyHint(currency: string): string {
  return `已上架,但该厂牌不支持本站结算币种 ${currency}。`
    + '同步不会自动把它下架(下架是产品决定,得有人按),所以这一行标黄提醒:'
    + '要么确认对方已为本站开通该币种,要么手动下架。';
}

/** 从来没拉到过清单那一档的说明。**必须写出来** —— 静默当成正常就等于没有这道闸。 */
export function vendorCurrencyUnknownHint(currency: string): string {
  return `币种信息尚未同步:还没有从供应商那里拉到过厂牌币种清单,所以判断不了这家厂牌支不支持 ${currency}。`
    + '为了不让上架页整个瘫掉,这一档照常放行 —— 但上架后请先用一局小额真钱核对金额。'
    + '拉不到清单时「服务状况」页会标黄。';
}

/** 上架被拒时回给运营的话。租户改不了这件事(商务关系在平台侧),所以话要指向平台。 */
export function vendorCurrencyBlockedMessage(vendorLabel: string, currency: string): string {
  return `${vendorLabel} 不支持本站结算币种 ${currency}(${VENDOR_CURRENCY_UNSUPPORTED_TAG}),不能新上架 ——`
    + '玩家开不了局,或者对方按别的币种记账、金额差两到三个数量级。已上架的可以下架;'
    + '要开通该币种是平台与供应商之间的动作,请联系平台。';
}

// ── 哪些来源受这道闸管(登记表,不是猜的)─────────────────────────────────────

/**
 * 受厂牌币种闸管的来源。判据来自 `PROVIDER_CAPS[*].vendorCurrencyGate` ——
 * **不在这里另写一张名单**:两张名单必然漂,而漂的形态是新接的一家静默不受管。
 */
export function currencyGatedProviders(): string[] {
  return Object.entries(PROVIDER_CAPS).filter(([, c]) => c.vendorCurrencyGate).map(([p]) => p);
}
