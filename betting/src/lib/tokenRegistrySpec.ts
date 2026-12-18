import type { TokenConfig } from './networks';

/**
 * 代币目录的**合并判定**。无 IO,可直接喂数据跑(`tokenRegistry.ts` 只负责走库与快照)。
 *
 * ⚠️ **合并,不是替换。** 替换的后果是:运维给以太坊加第 4 个币,而 USDT/USDC/DAI
 * 当场从生效列表里消失(库里只有新加那一行)—— 扫链随之停扫,钱转过来落在我方地址上
 * 而系统连日志都不会去拉。那是 F1 那个静默形态,**由一次「加个币」触发**。
 *
 * 口径:
 * · 同 symbol 的库行**覆盖**出厂默认的合约/小数位/顺序;
 * · 库里独有的 symbol **追加**;
 * · `depositEnabled: false` 的币**仍然留在这个列表里**,只是被标成不可充值 ——
 *   ⚠️ 这是本函数最容易被改坏的一条。停用的语义是「玩家选不到」,**不是「我们不认」**:
 *   充值地址是永久且公开的,停用之后老玩家照样会转过来,把它从列表里删掉
 *   = 扫链不再扫它 = 那些钱静默消失(F1 那个形态)。
 *   过滤展示是**上层**的事(`tenantVisibleTokens`),不是这一层的事;
 * · 出款代币:有库行标了 `isPayout` 就是它,否则保持出厂默认的第一个
 *   (全仓口径是「tokens[0] 就是 payoutToken」,而**表是没有顺序的**,
 *    这一步就是把 isPayout 这条语义翻译回数组顺序)。
 */
export interface RegRow {
  symbol: string; contract: string; decimals: number;
  sortOrder: number; isPayout: boolean;
  /** 玩家能不能选它充值。**关掉不等于不认它** —— 见下方 mergeTokenRows 的说明。 */
  depositEnabled: boolean;
}

export function mergeTokenRows(factory: TokenConfig[], rows: readonly RegRow[]): TokenConfig[] {
  if (rows.length === 0) return factory;

  const bySymbol = new Map(rows.map((r) => [r.symbol, r]));
  const out: { t: TokenConfig; order: number; payout: boolean }[] = [];
  factory.forEach((t, i) => {
    const r = bySymbol.get(t.symbol);
    out.push({
      t: r
        ? { ...t, contract: r.contract, decimals: r.decimals, depositEnabled: r.depositEnabled }
        : t,
      order: r ? r.sortOrder : i,
      payout: r?.isPayout ?? false,
    });
  });
  for (const r of rows) {
    if (factory.some((t) => t.symbol === r.symbol)) continue;
    out.push({
      t: {
        symbol: r.symbol, standard: 'ERC20', contract: r.contract,
        decimals: r.decimals, depositEnabled: r.depositEnabled,
      },
      order: r.sortOrder, payout: r.isPayout,
    });
  }
  out.sort((a, b) => a.order - b.order);
  const payout = out.findIndex((x) => x.payout);
  if (payout > 0) out.unshift(...out.splice(payout, 1));
  return out.map((x) => x.t);
}
