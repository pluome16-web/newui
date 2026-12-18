/**
 * EliteHubz **厂牌清单**(`/api/sm/services/allproviders`)的解析口径。
 * **无 IO、无 `server-only`、无 `node:` 依赖** —— 单测直接喂假响应跑(纪律 ②ˣ)。
 *
 * 单独成文件而不是并进 `spec.ts`:那个文件顶着 `node:crypto`(签名),
 * 而这一段将来可能被客户端侧的口径复用;也免得与正在改 `spec.ts` 的会话撞车。
 *
 * ── 对方这个字段的形状,我方**没有文档**(2026-09-05)──────────────────────
 * 对方 API 文档 §1.3 只说这个接口返回厂牌清单,没有写 `SupportedCurrencies` 的类型。
 * 我方手上的样本是去函 §1.2 里那张**人读的表格**(「MYR, USD, THB」),
 * 从表格反推不出 JSON 里是数组还是逗号串。所以:
 * ① 币种归一化(`normalizeCurrencies`)两种都接;
 * ② 厂牌码与厂牌名各有两个候选键(`Code`/`ProviderCode`、`Name`/`ProviderName`)——
 *    游戏清单接口用的是 `ProviderCode`/`ProviderName`,厂牌清单接口用哪一套没写死过。
 * **认不出来的条目直接丢掉,不造一个空码的行** —— 空码会和「清单里没有这家」
 * 混成同一个观察结果,而那两件事在判定里是不同的档位(见 `providerVendorSpec` 文件头)。
 *
 * ⚠️ 真拉通那天要回来核一次实际形状:**接得住 ≠ 接对了**。
 * 两种形状都能解析,意味着解析成功这件事**证明不了**我方读的是对的那个字段 ——
 * 判据是「解析出来的厂牌码,能不能和 `ProviderGame.vendorCode` 对上」,
 * 目录同步的 summary 里那个「不支持本站币种的厂牌数」就是这条的哨兵:
 * 它恒为 0 而 `vendors` 又不为 0 时,先怀疑是键取错了。
 */

import { normalizeCurrencies } from '@/lib/providerVendorSpec';

/** 对方一条厂牌记录里我方会读的那几个键(全部可选 —— 形状未经文档确认)。 */
export interface EhRawVendor {
  Code?: unknown;
  ProviderCode?: unknown;
  Name?: unknown;
  ProviderName?: unknown;
  SupportedCurrencies?: unknown;
}

export interface EhVendorRow {
  vendorCode: string;
  vendorName: string;
  supportedCurrencies: string[];
}

function pickString(...candidates: unknown[]): string {
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim();
  }
  return '';
}

/**
 * 对方响应 → 落库行。**同码重复时后写覆盖先写**(与目录同步对重复游戏码的处理同口径)。
 *
 * 入参刻意是 `unknown`:这个接口的信封形状没验过,调用方把 `Value` 原样递进来,
 * 数组 / `{Providers:[…]}` / `{Data:[…]}` 三种都接得住。不是数组也不是这两种 → 空数组,
 * 由调用方按「这一轮没拉到」处理(它**不会**被当成「对方说一个厂牌都没有」)。
 */
export function ehVendorRows(raw: unknown): EhVendorRow[] {
  const list = Array.isArray(raw)
    ? raw
    : (() => {
      const o = raw as { Providers?: unknown; Data?: unknown } | null | undefined;
      if (Array.isArray(o?.Providers)) return o.Providers;
      if (Array.isArray(o?.Data)) return o.Data;
      return [];
    })();

  const byCode = new Map<string, EhVendorRow>();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const v = item as EhRawVendor;
    const vendorCode = pickString(v.Code, v.ProviderCode);
    if (!vendorCode) continue; // 认不出码的条目丢掉,不造空码行
    byCode.set(vendorCode, {
      vendorCode,
      vendorName: pickString(v.Name, v.ProviderName) || vendorCode,
      supportedCurrencies: normalizeCurrencies(v.SupportedCurrencies),
    });
  }
  return [...byCode.values()];
}
